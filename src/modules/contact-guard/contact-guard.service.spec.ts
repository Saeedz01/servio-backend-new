import { ForbiddenException } from '@nestjs/common';
import { ContactBlockedException, ContactGuardService } from './contact-guard.service.js';
import type { PrismaService } from '../../prisma/prisma.service.js';

const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;

// Records every violation written, so a later check sees the earlier ones
// in its history, as the real table would.
function setup() {
  const violations: { action: string; createdAt: Date }[] = [];
  const prisma = {
    user: { findUnique: vi.fn().mockResolvedValue({ chatPausedUntil: null }), update: vi.fn((args: unknown) => args) },
    contactViolation: {
      findMany: vi.fn(async ({ where }: { where: { createdAt: { gte: Date } } }) =>
        violations.filter((v) => v.createdAt >= where.createdAt.gte),
      ),
      create: vi.fn((args: { data: { action: string } }) => {
        violations.push({ action: args.data.action, createdAt: new Date() });
        return args;
      }),
    },
    $transaction: vi.fn(async (ops: unknown[]) => Promise.all(ops)),
  };
  const guard = new ContactGuardService(prisma as unknown as PrismaService);
  return { prisma, guard, violations };
}

const who = { userId: 'user-1', context: 'chat' as const, conversationId: 'conv-1' };

async function blocked(promise: Promise<unknown>) {
  const error = await promise.catch((e: unknown) => e);
  expect(error).toBeInstanceOf(ContactBlockedException);
  expect((error as ContactBlockedException).getStatus()).toBe(422);
  return (error as ContactBlockedException).getResponse() as Record<string, unknown>;
}

describe('ContactGuardService', () => {
  it('clean text passes and records nothing', async () => {
    const { prisma, guard } = setup();
    await expect(guard.check(['Fan theek karna hai', null, '  ', '1500 lagenge'], who)).resolves.toBeUndefined();
    expect(prisma.contactViolation.findMany).not.toHaveBeenCalled();
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });

  it('1st and 2nd try in 24 hours are WARNED; the 3rd PAUSES chat for 24 hours', async () => {
    const { prisma, guard } = setup();

    const first = await blocked(guard.check('whatsapp karo', who));
    expect(first).toMatchObject({ code: 'CONTACT_BLOCKED', action: 'WARNED', triesLeft: 2, reasons: ['app'] });
    expect(first).not.toHaveProperty('pausedUntil');

    const second = await blocked(guard.check('number dein', who));
    expect(second).toMatchObject({ action: 'WARNED', triesLeft: 1 });
    expect(prisma.user.update).not.toHaveBeenCalled();

    const before = Date.now();
    const third = await blocked(guard.check('mera 03001234567', who));
    expect(third).toMatchObject({ action: 'PAUSED' });
    expect(third).not.toHaveProperty('triesLeft');
    const until = new Date(third.pausedUntil as string).getTime();
    expect(until).toBeGreaterThanOrEqual(before + DAY);
    expect(until).toBeLessThanOrEqual(Date.now() + DAY);
    expect(prisma.user.update).toHaveBeenCalledWith({ where: { id: 'user-1' }, data: { chatPausedUntil: expect.any(Date) } });

    // Each try is recorded with the masked excerpt, never the number itself.
    expect(prisma.contactViolation.create).toHaveBeenCalledTimes(3);
    const excerpt = prisma.contactViolation.create.mock.calls[2][0].data;
    expect(excerpt).toMatchObject({ userId: 'user-1', conversationId: 'conv-1', context: 'chat', action: 'PAUSED' });
    expect((excerpt as unknown as { excerpt: string }).excerpt).not.toContain('03001234567');
  });

  it('tries older than 24 hours do not count toward the pause', async () => {
    const { guard, violations } = setup();
    violations.push(
      { action: 'WARNED', createdAt: new Date(Date.now() - 2 * DAY) },
      { action: 'WARNED', createdAt: new Date(Date.now() - 2 * DAY) },
    );
    expect(await blocked(guard.check('whatsapp karo', who))).toMatchObject({ action: 'WARNED', triesLeft: 2 });
  });

  it('any try within 30 days after a pause is BLOCKED for 7 days', async () => {
    const { prisma, guard, violations } = setup();
    violations.push({ action: 'PAUSED', createdAt: new Date(Date.now() - 10 * DAY) });

    const body = await blocked(guard.check('call karo', who));
    expect(body).toMatchObject({ action: 'BLOCKED' });
    const until = new Date(body.pausedUntil as string).getTime();
    expect(until).toBeGreaterThan(Date.now() + 7 * DAY - HOUR);
    expect(until).toBeLessThanOrEqual(Date.now() + 7 * DAY);
    expect(prisma.user.update).toHaveBeenCalledTimes(1);
  });

  it('blocked before: the next block lasts 30 days', async () => {
    const { guard, violations } = setup();
    violations.push({ action: 'BLOCKED', createdAt: new Date(Date.now() - 20 * DAY) });

    const body = await blocked(guard.check('insta pe aao', who));
    expect(body).toMatchObject({ action: 'BLOCKED' });
    expect(new Date(body.pausedUntil as string).getTime()).toBeGreaterThan(Date.now() + 30 * DAY - HOUR);
  });

  it('a pause more than 30 days ago is forgotten', async () => {
    const { guard, violations } = setup();
    violations.push({ action: 'PAUSED', createdAt: new Date(Date.now() - 31 * DAY) });
    expect(await blocked(guard.check('whatsapp karo', who))).toMatchObject({ action: 'WARNED' });
  });

  it('a number split over recent messages is caught', async () => {
    const { guard } = setup();
    expect(await blocked(guard.check('567', { ...who, recent: ['0300', '1234'] }))).toMatchObject({
      reasons: ['split'],
    });
  });

  it('assertCanReach: 403 CHAT_PAUSED while chatPausedUntil is in the future, open otherwise', async () => {
    const { prisma, guard } = setup();
    const until = new Date(Date.now() + HOUR);
    prisma.user.findUnique.mockResolvedValueOnce({ chatPausedUntil: until });

    const error = await guard.assertCanReach('user-1').catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ForbiddenException);
    expect((error as ForbiddenException).getResponse()).toMatchObject({
      code: 'CHAT_PAUSED',
      pausedUntil: until.toISOString(),
    });
    expect(prisma.user.findUnique).toHaveBeenCalledWith({ where: { id: 'user-1' }, select: { chatPausedUntil: true } });

    prisma.user.findUnique.mockResolvedValueOnce({ chatPausedUntil: new Date(Date.now() - 1000) });
    await expect(guard.assertCanReach('user-1')).resolves.toBeUndefined();
    prisma.user.findUnique.mockResolvedValueOnce({ chatPausedUntil: null });
    await expect(guard.assertCanReach('user-1')).resolves.toBeUndefined();
    prisma.user.findUnique.mockResolvedValueOnce(null);
    await expect(guard.assertCanReach('user-1')).resolves.toBeUndefined();
  });
});
