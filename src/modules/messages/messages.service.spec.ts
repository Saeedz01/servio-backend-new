import { ForbiddenException, NotFoundException } from '@nestjs/common';
import { MessagesService } from './messages.service.js';
import type { PrismaService } from '../../prisma/prisma.service.js';
import type { ServioGateway } from '../../realtime/servio.gateway.js';
import { createMessageSchema } from './dto/create-message.dto.js';

// A fake PrismaService: every database method is a vi.fn() the test
// controls. No real database is touched.
function makePrismaMock() {
  return {
    user: { findUnique: vi.fn(), update: vi.fn() },
    provider: { findUnique: vi.fn() },
    conversation: { findMany: vi.fn(), findUnique: vi.fn() },
    contactReveal: { findMany: vi.fn(), findUnique: vi.fn().mockResolvedValue(null) },
    message: { findMany: vi.fn(), create: vi.fn(), updateMany: vi.fn() },
    userReport: { count: vi.fn().mockResolvedValue(0) },
    suspensionHistory: { create: vi.fn() },
  };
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
});
