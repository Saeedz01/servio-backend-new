import { ForbiddenException, Injectable, NotFoundException, Optional } from '@nestjs/common';
import { PrismaService } from '../../prisma/prisma.service.js';
import { maskContacts } from '../../common/contact-screening.js';
import { ServioGateway } from '../../realtime/servio.gateway.js';
import { SuspensionService } from '../users/suspension.service.js';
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
} as const;

const messageInclude = {
  sender: { select: { id: true, name: true } },
} as const;

@Injectable()
export class MessagesService {
  private readonly suspension: SuspensionService;

  constructor(
    private readonly prisma: PrismaService,
    @Optional() private readonly gateway?: ServioGateway,
    @Optional() suspension?: SuspensionService,
  ) {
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
    return rows.map((row) =>
      toConversationEntity(row, query.userId, {
        contactActive: activePairs.has(`${row.seekerId}:${row.providerId}`),
      }),
    );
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
    // While the contact unlock is live the parties may swap numbers
    // freely; once it has expired (or before it ever existed) contact
    // details in the text are masked.
    const unlocked = await this.isContactActive(conversation);
    const row = await this.prisma.message.create({
      data: { conversationId: id, senderId: dto.senderId, body: unlocked ? dto.body : maskContacts(dto.body) },
      include: messageInclude,
    });
    const entity = toMessageEntity(row);
    const otherUserId =
      dto.senderId === conversation.seekerId
        ? conversation.provider.userId
        : conversation.seekerId;
    this.gateway?.emitMessageCreated(otherUserId, entity);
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
