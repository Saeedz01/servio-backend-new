import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
  Optional,
  ServiceUnavailableException,
} from '@nestjs/common';
import { PushService } from '../push/push.service.js';
import { chatMessage } from '../push/push-messages.js';
import { PrismaService } from '../../prisma/prisma.service.js';
import { maskContacts } from '../../common/contact-screening.js';
import { ServioGateway } from '../../realtime/servio.gateway.js';
import { SuspensionService } from '../users/suspension.service.js';
import { ContactGuardService } from '../contact-guard/contact-guard.service.js';
import { SpeechService } from '../ai/speech/speech.service.js';
import type { AuthUser } from '../../common/auth/auth-user.js';
import {
  HIRED_VOICE_MAX_SECONDS,
  PRE_HIRE_LIMITS,
  SPLIT_WINDOW,
  allowance,
  chatStage,
  type ChatAllowance,
} from './chat-rules.js';
import type { ListConversationsQuery } from './dto/list-conversations.dto.js';
import type { ListMessagesQuery } from './dto/list-messages.dto.js';
import type { CreateMessageDto } from './dto/create-message.dto.js';
import type { MarkReadDto } from './dto/mark-read.dto.js';
import { toConversationEntity, type ConversationEntity } from './entities/conversation.entity.js';
import { toMessageEntity, type MessageEntity } from './entities/message.entity.js';

// Always load the booking, the seeker, and the provider (with its
// user) together with a conversation, so the response can show the
// booking status and the other party's name. The seeker's
// suspension fields and role are loaded too, so the message gate
// can tell a suspended seeker from the provider without a second
// read; the entity mapper ignores the extra fields.
const conversationInclude = {
  booking: { select: { id: true, status: true, contactUnlocked: true, contactExpiresAt: true } },
  seeker: {
    select: {
      id: true,
      name: true,
      phone: true,
      suspendedUntil: true,
      lastStrikeResetAt: true,
      role: { select: { role: true } },
    },
  },
  provider: {
    select: {
      id: true,
      userId: true,
      user: { select: { id: true, name: true, phone: true } },
    },
  },
  bid: { select: { status: true, job: { select: { status: true, title: true } } } },
} as const;

const messageInclude = {
  sender: { select: { id: true, name: true } },
} as const;

@Injectable()
export class MessagesService {
  private readonly suspension: SuspensionService;
  private readonly guard: ContactGuardService;

  constructor(
    private readonly prisma: PrismaService,
    @Optional() private readonly gateway?: ServioGateway,
    @Optional() suspension?: SuspensionService,
    @Optional() guard?: ContactGuardService,
    @Optional() private readonly speech?: SpeechService,
    @Optional() private readonly push?: PushService,
  ) {
    this.guard = guard ?? new ContactGuardService(prisma);
    // Optional so unit tests can construct the service with only
    // the Prisma mock; in the app the module always provides the
    // shared SuspensionService. The fallback uses the same Prisma
    // client, so the strike logic is still the single shared one.
    this.suspension = suspension ?? new SuspensionService(prisma);
  }

  async findAll(query: ListConversationsQuery): Promise<ConversationEntity[]> {
    const user = await this.prisma.user.findUnique({ where: { id: query.userId } });
    if (!user) {
      throw new NotFoundException(`User "${query.userId}" was not found.`);
    }
    const provider = await this.prisma.provider.findUnique({ where: { userId: query.userId } });
    const rows = await this.prisma.conversation.findMany({
      where: {
        OR: [
          { seekerId: query.userId },
          ...(provider ? [{ providerId: provider.id }] : []),
        ],
      },
      include: {
        ...conversationInclude,
        messages: { orderBy: { createdAt: 'desc' }, take: 1, include: messageInclude },
      },
      orderBy: { updatedAt: 'desc' },
    });
    // Job conversations carry no booking unlock flag: their
    // contact visibility lives on the pair's ContactReveal row
    // (created/charged by the award). Load those rows in one
    // query so otherParty.phone shows only while the award
    // reveal is still active — never before unlock, never after
    // the visibility window ends.
    const jobRows = rows.filter((row) => !row.booking && row.jobId);
    const activePairs = new Set<string>();
    if (jobRows.length > 0) {
      const reveals = await this.prisma.contactReveal.findMany({
        where: {
          OR: jobRows.map((row) => ({ seekerId: row.seekerId, providerId: row.providerId })),
        },
        select: { seekerId: true, providerId: true, expiresAt: true },
      });
      for (const reveal of reveals) {
        if (reveal.expiresAt === null || reveal.expiresAt.getTime() > Date.now()) {
          activePairs.add(`${reveal.seekerId}:${reveal.providerId}`);
        }
      }
    }
    const preHire = rows.filter((row) => chatStage(row) === 'pre_hire');
    const allowances = await this.allowances(preHire.map((r) => r.id), query.userId);
    return rows.map((row) =>
      toConversationEntity(row, query.userId, {
        contactActive: activePairs.has(`${row.seekerId}:${row.providerId}`),
        allowance: allowances.get(row.id),
      }),
    );
  }

  /** What `userId` may still send in each chat before hire. */
  private async allowances(conversationIds: string[], userId: string): Promise<Map<string, ChatAllowance>> {
    const out = new Map<string, ChatAllowance>();
    if (conversationIds.length === 0) return out;
    const grouped = await this.prisma.message.groupBy({
      by: ['conversationId', 'kind'],
      where: { conversationId: { in: conversationIds }, senderId: userId },
      _count: { _all: true },
    });
    for (const id of conversationIds) {
      const mine = grouped.filter((g) => g.conversationId === id);
      const total = mine.reduce((n, g) => n + g._count._all, 0);
      const voice = mine.find((g) => g.kind === 'VOICE')?._count._all ?? 0;
      out.set(id, allowance({ total, voice }));
    }
    return out;
  }

  /**
   * The customer opens (or reopens) the chat about one offer. Only the
   * customer can start it, so bidders cannot message people unasked.
   */
  async startOfferChat(bidId: string, actor: AuthUser) {
    const bid = await this.prisma.bid.findUnique({
      where: { id: bidId },
      include: { job: { select: { id: true, seekerId: true, status: true } } },
    });
    if (!bid || bid.job.seekerId !== actor.id) throw new NotFoundException('Offer not found.');
    let conversation = await this.prisma.conversation.findUnique({ where: { bidId }, select: { id: true } });
    if (!conversation) {
      if (bid.status !== 'PENDING' || bid.job.status !== 'PENDING') {
        throw new ConflictException({ message: 'This offer is closed.', code: 'CHAT_CLOSED' });
      }
      try {
        conversation = await this.prisma.conversation.create({
          data: { bidId, jobId: bid.job.id, seekerId: bid.job.seekerId, providerId: bid.providerId },
          select: { id: true },
        });
      } catch {
        // Two taps at once: the other one made it.
        conversation = await this.prisma.conversation.findUniqueOrThrow({ where: { bidId }, select: { id: true } });
      }
    }
    const [entity] = (await this.findAll({ userId: actor.id })).filter((c) => c.id === conversation.id);
    return entity;
  }

  async findMessages(id: string, query: ListMessagesQuery): Promise<MessageEntity[]> {
    await this.loadConversationForParty(id, query.userId);
    const rows = await this.prisma.message.findMany({
      where: { conversationId: id },
      include: messageInclude,
      orderBy: { createdAt: 'asc' },
    });
    return rows.map(toMessageEntity);
  }

  // The gate: only a party to the conversation may write, and a
  // booking conversation only once its booking's contact has been
  // unlocked (accept). A job conversation has no booking — the
  // award unlocked it — so the gate never locks it. A seeker
  // inside a strike suspension may not send (403, with the
  // suspension end time), after an expired suspension is cleared;
  // the provider party is NEVER gated by this rule, so a suspended
  // seeker cannot silence the provider's replies.
  async createMessage(id: string, dto: CreateMessageDto): Promise<MessageEntity> {
    const conversation = await this.loadConversationForParty(id, dto.senderId);
    if (dto.senderId === conversation.seekerId) {
      const currentSeeker = await this.suspension.applyExpiryReset(conversation.seeker);
      this.suspension.assertNotSuspended(currentSeeker, conversation.seeker.role.role);
    }
    if (conversation.booking && !conversation.booking.contactUnlocked) {
      throw new ForbiddenException(
        'Messages are locked until the provider accepts the booking.',
      );
    }
    this.assertNotClosed(conversation);
    if (chatStage(conversation) === 'pre_hire') {
      await this.preHireGate(id, dto.senderId, 'TEXT');
      await this.guard.check(dto.body, {
        userId: dto.senderId,
        context: 'chat',
        conversationId: id,
        recent: await this.recentTexts(id, dto.senderId),
      });
      return this.saveAndSend(conversation, { conversationId: id, senderId: dto.senderId, body: dto.body });
    }
    // Hired: while the contact unlock is live the parties may swap
    // numbers freely; once it has expired, contact details are masked.
    const unlocked = await this.isContactActive(conversation);
    return this.saveAndSend(conversation, {
      conversationId: id,
      senderId: dto.senderId,
      body: unlocked ? dto.body : maskContacts(dto.body),
    });
  }

  /**
   * A voice note. Before hire it is written out and screened like text,
   * and refused if it cannot be checked; the audio is kept only for the
   * two people in the chat.
   */
  async createVoice(
    id: string,
    senderId: string,
    audio: unknown,
    mimeType: string | undefined,
    seconds: number,
  ): Promise<MessageEntity> {
    const conversation = await this.loadConversationForParty(id, senderId);
    if (senderId === conversation.seekerId) {
      const currentSeeker = await this.suspension.applyExpiryReset(conversation.seeker);
      this.suspension.assertNotSuspended(currentSeeker, conversation.seeker.role.role);
    }
    if (conversation.booking && !conversation.booking.contactUnlocked) {
      throw new ForbiddenException('Messages are locked until the provider accepts the booking.');
    }
    if (!Buffer.isBuffer(audio) || audio.length < 1000) {
      throw new BadRequestException({ message: 'No audio received. Please record again.', code: 'VOICE_EMPTY' });
    }
    this.assertNotClosed(conversation);
    const preHire = chatStage(conversation) === 'pre_hire';
    const maxSeconds = preHire ? PRE_HIRE_LIMITS.voiceMaxSeconds : HIRED_VOICE_MAX_SECONDS;
    // Opus at 16-32 kbit/s: a generous size bound backs up the stated length.
    if (seconds > maxSeconds + 1 || audio.length > (maxSeconds + 5) * 8_000) {
      throw new BadRequestException({ message: `Voice notes can be up to ${maxSeconds} seconds.`, code: 'VOICE_TOO_LONG' });
    }
    if (preHire) await this.preHireGate(id, senderId, 'VOICE');
    const type = (mimeType ?? 'audio/webm').split(';')[0].trim();
    let transcript = '';
    try {
      transcript = this.speech ? (await this.speech.transcribe(audio, type, 'ur', senderId)).text : '';
    } catch {
      transcript = '';
    }
    if (preHire) {
      if (!this.speech || !transcript) {
        // Unchecked audio could carry a number: before hire it is not sent.
        throw new ServiceUnavailableException({
          message: 'The voice note could not be checked right now. Please type instead.',
          code: 'VOICE_UNCHECKED',
        });
      }
      await this.guard.check(transcript, {
        userId: senderId,
        context: 'voice',
        conversationId: id,
        recent: await this.recentTexts(id, senderId),
      });
    }
    const unlocked = !preHire && (await this.isContactActive(conversation));
    return this.saveAndSend(conversation, {
      conversationId: id,
      senderId,
      body: unlocked ? transcript : maskContacts(transcript),
      kind: 'VOICE',
      audioSeconds: Math.max(1, Math.round(seconds)),
      voiceClip: { create: { mimeType: type, data: new Uint8Array(audio) } },
    });
  }

  /** The audio of a voice note, for the two people in its chat. */
  async voiceAudio(messageId: string, userId: string): Promise<{ mimeType: string; data: Buffer }> {
    const message = await this.prisma.message.findUnique({
      where: { id: messageId },
      select: { conversationId: true, voiceClip: { select: { mimeType: true, data: true } } },
    });
    if (!message?.voiceClip) throw new NotFoundException('Voice note not found.');
    await this.loadConversationForParty(message.conversationId, userId);
    return { mimeType: message.voiceClip.mimeType, data: Buffer.from(message.voiceClip.data) };
  }

  /** An offer that lost, was withdrawn, or whose job closed: its chat is read only. */
  private assertNotClosed(conversation: Parameters<typeof chatStage>[0]): void {
    if (chatStage(conversation) === 'closed') {
      throw new ConflictException({ message: 'This offer is closed. The chat can still be read.', code: 'CHAT_CLOSED' });
    }
  }

  // Before hire: the offer must still be open, the sender's chat not
  // paused, and the per-side caps not used up.
  private async preHireGate(conversationId: string, senderId: string, kind: 'TEXT' | 'VOICE') {
    await this.guard.assertCanReach(senderId);
    const grouped = await this.prisma.message.groupBy({
      by: ['kind'],
      where: { conversationId, senderId },
      _count: { _all: true },
    });
    const total = grouped.reduce((n, g) => n + g._count._all, 0);
    const voice = grouped.find((g) => g.kind === 'VOICE')?._count._all ?? 0;
    const left = allowance({ total, voice });
    if (left.messagesLeft <= 0 || (kind === 'VOICE' && left.voiceLeft <= 0)) {
      throw new ForbiddenException({
        code: 'CHAT_LIMIT',
        message: 'You have used the messages allowed before hiring. Hire to keep talking.',
        allowance: left,
      });
    }
  }

  private async recentTexts(conversationId: string, senderId: string): Promise<string[]> {
    const rows = await this.prisma.message.findMany({
      where: {
        conversationId,
        senderId,
        createdAt: { gte: new Date(Date.now() - SPLIT_WINDOW.minutes * 60_000) },
      },
      orderBy: { createdAt: 'desc' },
      take: SPLIT_WINDOW.messages,
      select: { body: true },
    });
    return rows.map((r) => r.body).reverse();
  }

  private async saveAndSend(
    conversation: { id: string; seekerId: string; provider: { userId: string } },
    data: Parameters<PrismaService['message']['create']>[0]['data'],
  ): Promise<MessageEntity> {
    const [row] = await this.prisma.$transaction([
      this.prisma.message.create({ data, include: messageInclude }),
      this.prisma.conversation.update({ where: { id: conversation.id }, data: { updatedAt: new Date() } }),
    ]);
    const entity = toMessageEntity(row);
    const otherUserId = entity.senderId === conversation.seekerId ? conversation.provider.userId : conversation.seekerId;
    this.gateway?.emitMessageCreated(otherUserId, entity);
    // Same tag per chat: a burst of messages is one alert line that updates.
    const forRole = otherUserId === conversation.seekerId ? 'seeker' : 'provider';
    this.push?.notify(
      otherUserId,
      chatMessage(conversation.id, entity.sender?.name ?? 'Servio', entity.kind === 'VOICE' ? null : entity.body, forRole),
    );
    return entity;
  }

  async markRead(id: string, dto: MarkReadDto): Promise<{ updated: number }> {
    await this.loadConversationForParty(id, dto.userId);
    const result = await this.prisma.message.updateMany({
      where: { conversationId: id, senderId: { not: dto.userId }, isRead: false },
      data: { isRead: true },
    });
    return { updated: result.count };
  }

  private async isContactActive(conversation: {
    seekerId: string;
    providerId: string;
    booking: { contactUnlocked: boolean; contactExpiresAt: Date | null } | null;
  }): Promise<boolean> {
    const now = Date.now();
    if (conversation.booking) {
      return (
        conversation.booking.contactUnlocked &&
        (conversation.booking.contactExpiresAt === null || conversation.booking.contactExpiresAt.getTime() > now)
      );
    }
    const reveal = await this.prisma.contactReveal.findUnique({
      where: { seekerId_providerId: { seekerId: conversation.seekerId, providerId: conversation.providerId } },
      select: { expiresAt: true },
    });
    return !!reveal && (reveal.expiresAt === null || reveal.expiresAt.getTime() > now);
  }

  // Loads a conversation and enforces the party check: the caller
  // must be the seeker or the provider's user. 404 for a missing
  // conversation, 403 for anyone else.
  private async loadConversationForParty(id: string, userId: string) {
    const conversation = await this.prisma.conversation.findUnique({
      where: { id },
      include: conversationInclude,
    });
    if (!conversation) {
      throw new NotFoundException(`Conversation "${id}" was not found.`);
    }
    const isParty =
      userId === conversation.seekerId || userId === conversation.provider.userId;
    if (!isParty) {
      throw new ForbiddenException('Only a party to the conversation can access it.');
    }
    return conversation;
  }
}
