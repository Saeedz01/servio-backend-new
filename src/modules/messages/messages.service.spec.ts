import { ConflictException, ForbiddenException, HttpException, NotFoundException } from '@nestjs/common';
import { MessagesService } from './messages.service.js';
import type { PrismaService } from '../../prisma/prisma.service.js';
import type { ServioGateway } from '../../realtime/servio.gateway.js';
import { createMessageSchema } from './dto/create-message.dto.js';
import type { SpeechService } from '../ai/speech/speech.service.js';
import { PRE_HIRE_LIMITS } from './chat-rules.js';

// A fake PrismaService: every database method is a vi.fn() the test
// controls. No real database is touched.
// $transaction takes the array form (message.create + conversation.update)
// and the callback form; both run against this same mock.
function makePrismaMock() {
  const prisma = {
    user: { findUnique: vi.fn(), update: vi.fn() },
    provider: { findUnique: vi.fn() },
    bid: { findUnique: vi.fn() },
    conversation: {
      findMany: vi.fn().mockResolvedValue([]),
      findUnique: vi.fn(),
      findUniqueOrThrow: vi.fn(),
      create: vi.fn(),
      update: vi.fn().mockResolvedValue({}),
    },
    contactReveal: { findMany: vi.fn().mockResolvedValue([]), findUnique: vi.fn().mockResolvedValue(null) },
    contactViolation: { findMany: vi.fn().mockResolvedValue([]), create: vi.fn() },
    message: {
      findMany: vi.fn().mockResolvedValue([]),
      findUnique: vi.fn(),
      create: vi.fn(),
      updateMany: vi.fn(),
      groupBy: vi.fn().mockResolvedValue([]),
    },
    userReport: { count: vi.fn().mockResolvedValue(0) },
    suspensionHistory: { create: vi.fn() },
    $transaction: vi.fn(),
  };
  prisma.$transaction.mockImplementation(async (arg: unknown) =>
    typeof arg === 'function' ? (arg as (tx: unknown) => unknown)(prisma) : Promise.all(arg as unknown[]),
  );
  return prisma;
}

function makeGatewayMock() {
  return { emitMessageCreated: vi.fn() };
}

function conversationRow(overrides: Record<string, unknown> = {}) {
  return {
    id: 'conversation-1',
    bookingId: 'booking-1',
    jobId: null,
    seekerId: 'seeker-1',
    providerId: 'provider-1',
    createdAt: new Date(),
    updatedAt: new Date(),
    booking: { id: 'booking-1', status: 'ACCEPTED', contactUnlocked: true, contactExpiresAt: null },
    // The gate reads the seeker's suspension fields and role from
    // the conversation load; nulls here mean "not suspended".
    seeker: {
      id: 'seeker-1',
      name: 'Ayesha',
      phone: '0300-1111111',
      suspendedUntil: null,
      lastStrikeResetAt: null,
      role: { role: 'seeker' },
    },
    provider: {
      id: 'provider-1',
      userId: 'provider-user-1',
      user: { id: 'provider-user-1', name: 'Rafiq Ahmed', phone: '0300-2222222' },
    },
    messages: [],
    ...overrides,
  };
}

function messageRow(overrides: Record<string, unknown> = {}) {
  return {
    id: 'message-1',
    conversationId: 'conversation-1',
    senderId: 'seeker-1',
    body: 'Hello',
    isRead: false,
    createdAt: new Date('2026-11-29T06:00:00.000Z'),
    updatedAt: new Date('2026-11-29T06:00:00.000Z'),
    sender: { id: 'seeker-1', name: 'Ayesha' },
    ...overrides,
  };
}

describe('MessagesService', () => {
  it('findAll: shows the other party name and the last message to each party', async () => {
    const prisma = makePrismaMock();
    prisma.user.findUnique.mockResolvedValue({ id: 'seeker-1' });
    prisma.provider.findUnique.mockResolvedValue(null);
    prisma.conversation.findMany.mockResolvedValue([
      conversationRow({ messages: [messageRow()] }),
    ]);
    const service = new MessagesService(prisma as unknown as PrismaService);

    const asSeeker = await service.findAll({ userId: 'seeker-1' });

    expect(asSeeker).toHaveLength(1);
    expect(asSeeker[0].otherParty).toEqual({ id: 'provider-user-1', name: 'Rafiq Ahmed', phone: '0300-2222222' });
    expect(asSeeker[0].lastMessage?.body).toBe('Hello');
    expect(asSeeker[0].booking?.contactUnlocked).toBe(true);

    prisma.user.findUnique.mockResolvedValue({ id: 'provider-user-1' });
    prisma.provider.findUnique.mockResolvedValue({ id: 'provider-1' });
    const asProvider = await service.findAll({ userId: 'provider-user-1' });
    expect(asProvider[0].otherParty).toEqual({ id: 'seeker-1', name: 'Ayesha', phone: '0300-1111111' });
  });

  it('findAll: rejects an unknown user', async () => {
    const prisma = makePrismaMock();
    prisma.user.findUnique.mockResolvedValue(null);
    const service = new MessagesService(prisma as unknown as PrismaService);

    await expect(service.findAll({ userId: 'missing' })).rejects.toBeInstanceOf(NotFoundException);
  });

  it('findMessages: rejects a non-party and a missing conversation', async () => {
    const prisma = makePrismaMock();
    prisma.conversation.findUnique.mockResolvedValue(conversationRow());
    const service = new MessagesService(prisma as unknown as PrismaService);

    await expect(
      service.findMessages('conversation-1', { userId: 'stranger-1' }),
    ).rejects.toBeInstanceOf(ForbiddenException);

    prisma.conversation.findUnique.mockResolvedValue(null);
    await expect(
      service.findMessages('missing', { userId: 'seeker-1' }),
    ).rejects.toBeInstanceOf(NotFoundException);
  });

  it('createMessage: blocks messages while the booking is still locked', async () => {
    const prisma = makePrismaMock();
    prisma.conversation.findUnique.mockResolvedValue(
      conversationRow({
        booking: { id: 'booking-1', status: 'PENDING', contactUnlocked: false },
      }),
    );
    const service = new MessagesService(prisma as unknown as PrismaService);

    await expect(
      service.createMessage('conversation-1', { senderId: 'seeker-1', body: 'Hello' }),
    ).rejects.toBeInstanceOf(ForbiddenException);
    expect(prisma.message.create).not.toHaveBeenCalled();
  });

  it('createMessage: the lock blocks the provider sender too, with the locked reason', async () => {
    const prisma = makePrismaMock();
    prisma.conversation.findUnique.mockResolvedValue(
      conversationRow({
        booking: { id: 'booking-1', status: 'PENDING', contactUnlocked: false },
      }),
    );
    const service = new MessagesService(prisma as unknown as PrismaService);

    const error = await service
      .createMessage('conversation-1', { senderId: 'provider-user-1', body: 'Hello' })
      .catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(ForbiddenException);
    expect((error as ForbiddenException).message).toContain('locked');
    expect(prisma.message.create).not.toHaveBeenCalled();
  });

  it('createMessage: an unlocked booking conversation allows sends from either party', async () => {
    const prisma = makePrismaMock();
    const gateway = makeGatewayMock();
    prisma.conversation.findUnique.mockResolvedValue(
      conversationRow({
        booking: { id: 'booking-1', status: 'ACCEPTED', contactUnlocked: true, contactExpiresAt: null },
      }),
    );
    prisma.message.create.mockResolvedValue(messageRow());
    const service = new MessagesService(
      prisma as unknown as PrismaService,
      gateway as unknown as ServioGateway,
    );

    const created = await service.createMessage('conversation-1', {
      senderId: 'seeker-1',
      body: 'Hello',
    });

    expect(created.body).toBe('Hello');
    expect(prisma.message.create).toHaveBeenCalledTimes(1);
    // Saved together with the conversation's updatedAt bump.
    expect(prisma.$transaction).toHaveBeenCalledTimes(1);
    expect(prisma.conversation.update).toHaveBeenCalledWith({
      where: { id: 'conversation-1' },
      data: { updatedAt: expect.any(Date) },
    });
  });

  it('createMessage: phone numbers pass through while the booking unlock is active, and are masked once it expires', async () => {
    const prisma = makePrismaMock();
    prisma.message.create.mockImplementation(async ({ data }: { data: { body: string } }) =>
      messageRow({ body: data.body }),
    );
    const service = new MessagesService(prisma as unknown as PrismaService);
    const body = 'Call me on 03001234567';

    prisma.conversation.findUnique.mockResolvedValue(
      conversationRow({
        booking: {
          id: 'booking-1',
          status: 'ACCEPTED',
          contactUnlocked: true,
          contactExpiresAt: new Date(Date.now() + 60_000),
        },
      }),
    );
    const live = await service.createMessage('conversation-1', { senderId: 'seeker-1', body });
    expect(live.body).toBe(body);

    prisma.conversation.findUnique.mockResolvedValue(
      conversationRow({
        booking: {
          id: 'booking-1',
          status: 'ACCEPTED',
          contactUnlocked: true,
          contactExpiresAt: new Date(Date.now() - 1000),
        },
      }),
    );
    const expired = await service.createMessage('conversation-1', { senderId: 'provider-user-1', body });
    expect(expired.body).not.toContain('03001234567');
    expect(expired.body).toContain('Call me');
  });

  it('createMessage: allows messages in a job conversation, which has no booking to lock it', async () => {
    const prisma = makePrismaMock();
    const gateway = makeGatewayMock();
    // A conversation created by the award transaction: no booking,
    // jobId set. The award unlocked it, so no 403.
    prisma.conversation.findUnique.mockResolvedValue(
      conversationRow({ bookingId: null, jobId: 'job-1', booking: null }),
    );
    const service = new MessagesService(
      prisma as unknown as PrismaService,
      gateway as unknown as ServioGateway,
    );

    prisma.message.create.mockResolvedValue(messageRow());
    const created = await service.createMessage('conversation-1', {
      senderId: 'seeker-1',
      body: 'Hello',
    });

    expect(created.body).toBe('Hello');
    expect(gateway.emitMessageCreated).toHaveBeenCalledWith('provider-user-1', created);
  });

  it('createMessage: in a job conversation, contacts are masked unless the pair has an active contact reveal', async () => {
    const prisma = makePrismaMock();
    prisma.conversation.findUnique.mockResolvedValue(
      conversationRow({ bookingId: null, jobId: 'job-1', booking: null }),
    );
    prisma.message.create.mockImplementation(async ({ data }: { data: { body: string } }) =>
      messageRow({ body: data.body }),
    );
    const service = new MessagesService(prisma as unknown as PrismaService);
    const body = 'My number is 03001234567';

    // No reveal row: the number is masked.
    const noReveal = await service.createMessage('conversation-1', { senderId: 'seeker-1', body });
    expect(noReveal.body).not.toContain('03001234567');
    expect(prisma.contactReveal.findUnique).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { seekerId_providerId: { seekerId: 'seeker-1', providerId: 'provider-1' } },
      }),
    );

    // Expired reveal: still masked.
    prisma.contactReveal.findUnique.mockResolvedValue({ expiresAt: new Date(Date.now() - 1000) });
    const expired = await service.createMessage('conversation-1', { senderId: 'seeker-1', body });
    expect(expired.body).not.toContain('03001234567');

    // Active (or open-ended) reveal: the number passes through.
    prisma.contactReveal.findUnique.mockResolvedValue({ expiresAt: new Date(Date.now() + 60_000) });
    const active = await service.createMessage('conversation-1', { senderId: 'seeker-1', body });
    expect(active.body).toBe(body);
    prisma.contactReveal.findUnique.mockResolvedValue({ expiresAt: null });
    const openEnded = await service.createMessage('conversation-1', { senderId: 'provider-user-1', body });
    expect(openEnded.body).toBe(body);
  });

  it('createMessageSchema: bodies are required and at most 2000 characters', () => {
    const senderId = '11111111-1111-4111-8111-111111111111';
    expect(createMessageSchema.safeParse({ senderId, body: 'x'.repeat(2000) }).success).toBe(true);
    expect(createMessageSchema.safeParse({ senderId, body: 'x'.repeat(2001) }).success).toBe(false);
    expect(createMessageSchema.safeParse({ senderId, body: '   ' }).success).toBe(false);
  });

  it('createMessage: blocks a non-party, and notifies only the other party', async () => {
    const prisma = makePrismaMock();
    const gateway = makeGatewayMock();
    prisma.conversation.findUnique.mockResolvedValue(conversationRow());
    const service = new MessagesService(
      prisma as unknown as PrismaService,
      gateway as unknown as ServioGateway,
    );

    await expect(
      service.createMessage('conversation-1', { senderId: 'stranger-1', body: 'Hello' }),
    ).rejects.toBeInstanceOf(ForbiddenException);

    prisma.message.create.mockResolvedValue(messageRow());
    const created = await service.createMessage('conversation-1', {
      senderId: 'seeker-1',
      body: 'Hello',
    });

    expect(created.body).toBe('Hello');
    expect(created.sender?.name).toBe('Ayesha');
    expect(gateway.emitMessageCreated).toHaveBeenCalledWith('provider-user-1', created);
  });

  it('createMessage: a suspended seeker cannot send, but the provider can still reply and expiry reopens sending', async () => {
    const prisma = makePrismaMock();
    const gateway = makeGatewayMock();
    const until = new Date(Date.now() + 60_000);
    prisma.conversation.findUnique.mockResolvedValue(
      conversationRow({
        seeker: {
          id: 'seeker-1',
          name: 'Ayesha',
          suspendedUntil: until,
          lastStrikeResetAt: null,
          role: { role: 'seeker' },
        },
      }),
    );
    const service = new MessagesService(
      prisma as unknown as PrismaService,
      gateway as unknown as ServioGateway,
    );

    try {
      await service.createMessage('conversation-1', { senderId: 'seeker-1', body: 'Hello' });
      expect.unreachable('a suspended seeker should not send a message');
    } catch (error) {
      expect(error).toBeInstanceOf(ForbiddenException);
      const response = (error as ForbiddenException).getResponse() as Record<string, unknown>;
      expect(response.suspendedUntil).toBe(until.toISOString());
    }
    expect(prisma.message.create).not.toHaveBeenCalled();

    // The provider party is never gated by the seeker's suspension.
    prisma.message.create.mockResolvedValue(messageRow({ senderId: 'provider-user-1' }));
    const reply = await service.createMessage('conversation-1', {
      senderId: 'provider-user-1',
      body: 'On my way',
    });
    expect(reply.body).toBe('Hello');

    // After expiry the seeker can send again (the reset is persisted).
    prisma.conversation.findUnique.mockResolvedValue(
      conversationRow({
        seeker: {
          id: 'seeker-1',
          name: 'Ayesha',
          suspendedUntil: new Date(Date.now() - 1000),
          lastStrikeResetAt: null,
          role: { role: 'seeker' },
        },
      }),
    );
    prisma.message.create.mockResolvedValue(messageRow());
    const sent = await service.createMessage('conversation-1', {
      senderId: 'seeker-1',
      body: 'Hello again',
    });
    expect(sent.body).toBe('Hello');
    expect(prisma.user.update).toHaveBeenCalledWith({
      where: { id: 'seeker-1' },
      data: { suspendedUntil: null, lastStrikeResetAt: expect.any(Date) },
    });
  });

  it('markRead: marks only the other party messages read, and rejects a non-party', async () => {
    const prisma = makePrismaMock();
    prisma.conversation.findUnique.mockResolvedValue(conversationRow());
    prisma.message.updateMany.mockResolvedValue({ count: 2 });
    const service = new MessagesService(prisma as unknown as PrismaService);

    const result = await service.markRead('conversation-1', { userId: 'seeker-1' });

    expect(result).toEqual({ updated: 2 });
    expect(prisma.message.updateMany).toHaveBeenCalledWith({
      where: { conversationId: 'conversation-1', senderId: { not: 'seeker-1' }, isRead: false },
      data: { isRead: true },
    });

    await expect(
      service.markRead('conversation-1', { userId: 'stranger-1' }),
    ).rejects.toBeInstanceOf(ForbiddenException);
  });

  it('findAll: otherParty.phone is null while locked or expired, real only while unlocked', async () => {
    const prisma = makePrismaMock();
    prisma.user.findUnique.mockResolvedValue({ id: 'seeker-1' });
    prisma.provider.findUnique.mockResolvedValue(null);
    const service = new MessagesService(prisma as unknown as PrismaService);

    // Locked booking (not accepted): no number, either direction.
    prisma.conversation.findMany.mockResolvedValue([
      conversationRow({
        booking: { id: 'booking-1', status: 'PENDING', contactUnlocked: false, contactExpiresAt: null },
      }),
    ]);
    const locked = await service.findAll({ userId: 'seeker-1' });
    expect(locked[0].otherParty?.phone).toBeNull();
    expect(JSON.stringify(locked)).not.toContain('0300-2222222');

    // Accepted but the visibility window has ended: hidden again.
    prisma.conversation.findMany.mockResolvedValue([
      conversationRow({
        booking: {
          id: 'booking-1',
          status: 'ACCEPTED',
          contactUnlocked: true,
          contactExpiresAt: new Date(Date.now() - 1000),
        },
      }),
    ]);
    const expired = await service.findAll({ userId: 'seeker-1' });
    expect(expired[0].otherParty?.phone).toBeNull();
    expect(expired[0].booking?.contactExpiresAt).toBeInstanceOf(Date);
  });

  it('findAll: a job conversation shows the phone only while the award reveal is active', async () => {
    const prisma = makePrismaMock();
    prisma.user.findUnique.mockResolvedValue({ id: 'provider-user-1' });
    prisma.provider.findUnique.mockResolvedValue({ id: 'provider-1' });
    prisma.conversation.findMany.mockResolvedValue([
      conversationRow({ bookingId: null, jobId: 'job-1', booking: null }),
    ]);
    const service = new MessagesService(prisma as unknown as PrismaService);

    prisma.contactReveal.findMany.mockResolvedValue([
      { seekerId: 'seeker-1', providerId: 'provider-1', expiresAt: new Date(Date.now() + 60_000) },
    ]);
    const active = await service.findAll({ userId: 'provider-user-1' });
    expect(active[0].otherParty).toEqual({ id: 'seeker-1', name: 'Ayesha', phone: '0300-1111111' });

    prisma.contactReveal.findMany.mockResolvedValue([
      { seekerId: 'seeker-1', providerId: 'provider-1', expiresAt: new Date(Date.now() - 1000) },
    ]);
    const expired = await service.findAll({ userId: 'provider-user-1' });
    expect(expired[0].otherParty?.phone).toBeNull();

    // No reveal row at all (never unlocked): still hidden.
    prisma.contactReveal.findMany.mockResolvedValue([]);
    const none = await service.findAll({ userId: 'provider-user-1' });
    expect(none[0].otherParty?.phone).toBeNull();
    expect(JSON.stringify(none)).not.toContain('0300-1111111');
  });
  describe('chat about an offer (job conversations)', () => {
    // An open offer on an open job, no booking: the pre-hire stage.
    function offerChat(bidStatus = 'PENDING', jobStatus = 'PENDING', overrides: Record<string, unknown> = {}) {
      return conversationRow({
        bookingId: null,
        booking: null,
        jobId: 'job-1',
        bidId: 'bid-1',
        bid: { status: bidStatus, job: { status: jobStatus, title: 'Fan not working' } },
        ...overrides,
      });
    }

    function sentSoFar(total: number, voice = 0) {
      return [
        ...(total - voice > 0 ? [{ kind: 'TEXT', _count: { _all: total - voice } }] : []),
        ...(voice > 0 ? [{ kind: 'VOICE', _count: { _all: voice } }] : []),
      ];
    }

    function setupChat(row = offerChat(), speech?: { transcribe: ReturnType<typeof vi.fn> }) {
      const prisma = makePrismaMock();
      const gateway = makeGatewayMock();
      prisma.conversation.findUnique.mockResolvedValue(row);
      prisma.message.create.mockImplementation(async ({ data }: { data: { body: string } }) =>
        messageRow({ body: data.body }),
      );
      const service = new MessagesService(
        prisma as unknown as PrismaService,
        gateway as unknown as ServioGateway,
        undefined,
        undefined,
        speech as unknown as SpeechService,
      );
      return { prisma, gateway, service };
    }

    const audio = Buffer.alloc(20_000, 1);

    it('pre-hire: a clean message is saved and counted against the cap', async () => {
      const { prisma, gateway, service } = setupChat();
      prisma.message.groupBy.mockResolvedValue(sentSoFar(PRE_HIRE_LIMITS.messagesPerSide - 1));

      const sent = await service.createMessage('conversation-1', { senderId: 'seeker-1', body: 'Kitne din lagenge?' });

      expect(sent.body).toBe('Kitne din lagenge?');
      expect(prisma.message.groupBy).toHaveBeenCalledWith({
        by: ['kind'],
        where: { conversationId: 'conversation-1', senderId: 'seeker-1' },
        _count: { _all: true },
      });
      expect(gateway.emitMessageCreated).toHaveBeenCalledWith('provider-user-1', sent);
    });

    it('pre-hire: once a side used its messages, the next one is a 403 CHAT_LIMIT and nothing is saved', async () => {
      const { prisma, gateway, service } = setupChat();
      prisma.message.groupBy.mockResolvedValue(sentSoFar(PRE_HIRE_LIMITS.messagesPerSide, 2));

      const error = await service
        .createMessage('conversation-1', { senderId: 'provider-user-1', body: 'Hello' })
        .catch((e: unknown) => e);

      expect(error).toBeInstanceOf(ForbiddenException);
      expect((error as ForbiddenException).getResponse()).toMatchObject({
        code: 'CHAT_LIMIT',
        allowance: { messagesLeft: 0, voiceLeft: 0 },
      });
      expect(prisma.message.create).not.toHaveBeenCalled();
      expect(gateway.emitMessageCreated).not.toHaveBeenCalled();
    });

    it('pre-hire: a sender whose chat is paused gets 403 CHAT_PAUSED', async () => {
      const { prisma, service } = setupChat();
      prisma.user.findUnique.mockResolvedValue({ chatPausedUntil: new Date(Date.now() + 60_000) });

      const error = await service
        .createMessage('conversation-1', { senderId: 'seeker-1', body: 'Hello' })
        .catch((e: unknown) => e);
      expect((error as ForbiddenException).getResponse()).toMatchObject({ code: 'CHAT_PAUSED' });
      expect(prisma.message.create).not.toHaveBeenCalled();
    });

    it('pre-hire: contact details are blocked (422), the try is recorded, and nothing is saved or sent', async () => {
      const { prisma, gateway, service } = setupChat();

      const error = await service
        .createMessage('conversation-1', { senderId: 'seeker-1', body: 'Mera number 03001234567 hai' })
        .catch((e: unknown) => e);

      expect(error).toBeInstanceOf(HttpException);
      expect((error as HttpException).getStatus()).toBe(422);
      expect((error as HttpException).getResponse()).toMatchObject({ code: 'CONTACT_BLOCKED', action: 'WARNED' });
      expect(prisma.contactViolation.create).toHaveBeenCalledWith({
        data: expect.objectContaining({ userId: 'seeker-1', conversationId: 'conversation-1', context: 'chat' }),
      });
      expect(prisma.message.create).not.toHaveBeenCalled();
      expect(prisma.$transaction.mock.calls.some(([arg]) => Array.isArray(arg) && arg.length === 2)).toBe(false);
      expect(gateway.emitMessageCreated).not.toHaveBeenCalled();
    });

    it('pre-hire: a number split over the sender\'s recent messages is blocked', async () => {
      const { prisma, service } = setupChat();
      // recentTexts reads newest first and reverses.
      prisma.message.findMany.mockResolvedValue([{ body: '1234' }, { body: '0300' }]);

      const error = await service
        .createMessage('conversation-1', { senderId: 'seeker-1', body: '567' })
        .catch((e: unknown) => e);
      expect((error as HttpException).getResponse()).toMatchObject({ code: 'CONTACT_BLOCKED', reasons: ['split'] });
      expect(prisma.message.create).not.toHaveBeenCalled();
    });

    // A closed offer chat (lost / withdrawn / job closed) is read only.
    it('closed: a message on a lost offer is rejected (409 CHAT_CLOSED) and nothing is saved', async () => {
      const { prisma, service } = setupChat(offerChat('REJECTED', 'AWARDED'));

      const error = await service
        .createMessage('conversation-1', { senderId: 'provider-user-1', body: 'Hello?' })
        .catch((e: unknown) => e);
      expect(error).toBeInstanceOf(ConflictException);
      expect((error as HttpException).getResponse()).toMatchObject({ code: 'CHAT_CLOSED' });
      expect(prisma.message.create).not.toHaveBeenCalled();
    });

    it('hired: numbers pass while the reveal is active and are masked once it expires; no cap or guard', async () => {
      const { prisma, service } = setupChat(offerChat('ACCEPTED', 'AWARDED'));
      prisma.message.groupBy.mockResolvedValue(sentSoFar(50));
      const body = 'Mera number 03001234567 hai';

      prisma.contactReveal.findUnique.mockResolvedValue({ expiresAt: new Date(Date.now() + 60_000) });
      const live = await service.createMessage('conversation-1', { senderId: 'seeker-1', body });
      expect(live.body).toBe(body);

      prisma.contactReveal.findUnique.mockResolvedValue({ expiresAt: new Date(Date.now() - 1000) });
      const expired = await service.createMessage('conversation-1', { senderId: 'seeker-1', body });
      expect(expired.body).not.toContain('03001234567');
      expect(expired.body).toContain('Mera number');

      expect(prisma.message.groupBy).not.toHaveBeenCalled();
      expect(prisma.contactViolation.create).not.toHaveBeenCalled();
    });

    it('voice before hire is refused (503 VOICE_UNCHECKED) when it cannot be written out', async () => {
      // No speech service at all.
      const none = setupChat();
      const error = await none.service.createVoice('conversation-1', 'seeker-1', audio, 'audio/webm', 10).catch((e: unknown) => e);
      expect((error as HttpException).getStatus()).toBe(503);
      expect((error as HttpException).getResponse()).toMatchObject({ code: 'VOICE_UNCHECKED' });
      expect(none.prisma.message.create).not.toHaveBeenCalled();

      // Transcription fails.
      const failing = setupChat(offerChat(), { transcribe: vi.fn().mockRejectedValue(new Error('down')) });
      const again = await failing.service.createVoice('conversation-1', 'seeker-1', audio, 'audio/webm', 10).catch((e: unknown) => e);
      expect((again as HttpException).getResponse()).toMatchObject({ code: 'VOICE_UNCHECKED' });
      expect(failing.prisma.message.create).not.toHaveBeenCalled();
    });

    it('voice before hire: a transcript with contact details is blocked; a clean one is saved with its audio', async () => {
      const transcribe = vi.fn().mockResolvedValueOnce({ text: 'whatsapp pe baat karo' }).mockResolvedValueOnce({ text: 'kal aa jaunga' });
      const { prisma, service } = setupChat(offerChat(), { transcribe });

      const error = await service.createVoice('conversation-1', 'seeker-1', audio, 'audio/webm', 10).catch((e: unknown) => e);
      expect((error as HttpException).getStatus()).toBe(422);
      expect(prisma.contactViolation.create).toHaveBeenCalledWith({ data: expect.objectContaining({ context: 'voice' }) });
      expect(prisma.message.create).not.toHaveBeenCalled();

      await service.createVoice('conversation-1', 'seeker-1', audio, 'audio/webm;codecs=opus', 10);
      expect(prisma.message.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            body: 'kal aa jaunga',
            kind: 'VOICE',
            audioSeconds: 10,
            voiceClip: { create: { mimeType: 'audio/webm', data: expect.any(Uint8Array) } },
          }),
        }),
      );
    });

    it('voice before hire: longer than 30 s, or past the voice cap, is refused', async () => {
      const transcribe = vi.fn().mockResolvedValue({ text: 'ok' });
      const { prisma, service } = setupChat(offerChat(), { transcribe });

      const tooLong = await service.createVoice('conversation-1', 'seeker-1', audio, 'audio/webm', 45).catch((e: unknown) => e);
      expect((tooLong as HttpException).getResponse()).toMatchObject({ code: 'VOICE_TOO_LONG' });

      prisma.message.groupBy.mockResolvedValue(sentSoFar(PRE_HIRE_LIMITS.voicePerSide, PRE_HIRE_LIMITS.voicePerSide));
      const capped = await service.createVoice('conversation-1', 'seeker-1', audio, 'audio/webm', 10).catch((e: unknown) => e);
      expect((capped as HttpException).getResponse()).toMatchObject({ code: 'CHAT_LIMIT' });
      expect(transcribe).not.toHaveBeenCalled();
      expect(prisma.message.create).not.toHaveBeenCalled();
    });

    it('startOfferChat: only the job seeker can start it; it is created once and reused', async () => {
      const prisma = makePrismaMock();
      const service = new MessagesService(prisma as unknown as PrismaService);
      prisma.bid.findUnique.mockResolvedValue({
        id: 'bid-1',
        providerId: 'provider-1',
        status: 'PENDING',
        job: { id: 'job-1', seekerId: 'seeker-1', status: 'PENDING' },
      });

      // The bidder and another customer cannot open it.
      await expect(service.startOfferChat('bid-1', { id: 'provider-user-1' } as never)).rejects.toBeInstanceOf(NotFoundException);
      await expect(service.startOfferChat('bid-1', { id: 'seeker-2' } as never)).rejects.toBeInstanceOf(NotFoundException);
      expect(prisma.conversation.create).not.toHaveBeenCalled();

      prisma.conversation.findUnique.mockResolvedValueOnce(null);
      prisma.conversation.create.mockResolvedValue({ id: 'conversation-1' });
      prisma.user.findUnique.mockResolvedValue({ id: 'seeker-1' });
      prisma.provider.findUnique.mockResolvedValue(null);
      prisma.conversation.findMany.mockResolvedValue([offerChat()]);

      const started = await service.startOfferChat('bid-1', { id: 'seeker-1' } as never);
      expect(prisma.conversation.create).toHaveBeenCalledWith({
        data: { bidId: 'bid-1', jobId: 'job-1', seekerId: 'seeker-1', providerId: 'provider-1' },
        select: { id: true },
      });
      expect(started).toMatchObject({ id: 'conversation-1', bidId: 'bid-1', stage: 'pre_hire', jobTitle: 'Fan not working' });
      expect(started.allowance).toEqual({
        messagesLeft: PRE_HIRE_LIMITS.messagesPerSide,
        voiceLeft: PRE_HIRE_LIMITS.voicePerSide,
        voiceMaxSeconds: PRE_HIRE_LIMITS.voiceMaxSeconds,
      });
      expect(started.otherParty?.phone).toBeNull();

      prisma.conversation.findUnique.mockResolvedValueOnce({ id: 'conversation-1' });
      await service.startOfferChat('bid-1', { id: 'seeker-1' } as never);
      expect(prisma.conversation.create).toHaveBeenCalledTimes(1);
    });

    it('startOfferChat: a closed offer cannot start a new chat (409 CHAT_CLOSED)', async () => {
      const prisma = makePrismaMock();
      const service = new MessagesService(prisma as unknown as PrismaService);
      prisma.conversation.findUnique.mockResolvedValue(null);

      prisma.bid.findUnique.mockResolvedValueOnce({
        id: 'bid-1',
        providerId: 'provider-1',
        status: 'WITHDRAWN',
        job: { id: 'job-1', seekerId: 'seeker-1', status: 'PENDING' },
      });
      const error = await service.startOfferChat('bid-1', { id: 'seeker-1' } as never).catch((e: unknown) => e);
      expect(error).toBeInstanceOf(ConflictException);
      expect((error as ConflictException).getResponse()).toMatchObject({ code: 'CHAT_CLOSED' });

      prisma.bid.findUnique.mockResolvedValueOnce({
        id: 'bid-1',
        providerId: 'provider-1',
        status: 'PENDING',
        job: { id: 'job-1', seekerId: 'seeker-1', status: 'CANCELLED' },
      });
      await expect(service.startOfferChat('bid-1', { id: 'seeker-1' } as never)).rejects.toBeInstanceOf(ConflictException);
      expect(prisma.conversation.create).not.toHaveBeenCalled();
    });

    it('voiceAudio: only the two people in the chat can play a voice note', async () => {
      const prisma = makePrismaMock();
      const service = new MessagesService(prisma as unknown as PrismaService);
      prisma.message.findUnique.mockResolvedValue({
        conversationId: 'conversation-1',
        voiceClip: { mimeType: 'audio/webm', data: new Uint8Array([1, 2, 3]) },
      });
      prisma.conversation.findUnique.mockResolvedValue(offerChat());

      await expect(service.voiceAudio('message-1', 'stranger-1')).rejects.toBeInstanceOf(ForbiddenException);
      const clip = await service.voiceAudio('message-1', 'provider-user-1');
      expect(clip.mimeType).toBe('audio/webm');
      expect([...clip.data]).toEqual([1, 2, 3]);

      prisma.message.findUnique.mockResolvedValue({ conversationId: 'conversation-1', voiceClip: null });
      await expect(service.voiceAudio('message-1', 'seeker-1')).rejects.toBeInstanceOf(NotFoundException);
    });
  });
});
