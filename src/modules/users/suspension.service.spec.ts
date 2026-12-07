import { ForbiddenException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { SuspensionService, STRIKE_LIMIT, SUSPENSION_DAYS } from './suspension.service.js';
import type { PrismaService } from '../../prisma/prisma.service.js';

// Cast the fake client to a transaction client, as the review
// transaction does in production.
function txOf(prisma: unknown): Prisma.TransactionClient {
  return prisma as unknown as Prisma.TransactionClient;
}

// A fake PrismaService / transaction client: the suspension
// service takes the client as an argument, so the same mock
// stands in for both. No real database is touched.
function makePrismaMock() {
  return {
    user: { findUnique: vi.fn(), update: vi.fn() },
    userReport: { count: vi.fn() },
    suspensionHistory: { create: vi.fn() },
    platformSettings: { findUnique: vi.fn().mockResolvedValue(null) },
    $queryRaw: vi.fn(),
  };
}

function suspendedUser(overrides: Record<string, unknown> = {}) {
  return {
    id: 'seeker-1',
    suspendedUntil: new Date(Date.now() + 3 * 24 * 60 * 60 * 1000),
    lastStrikeResetAt: null,
    ...overrides,
  };
}

describe('SuspensionService', () => {
  it('countStrikes: counts every approved report when there has been no reset', async () => {
    const prisma = makePrismaMock();
    prisma.user.findUnique.mockResolvedValue({ lastStrikeResetAt: null });
    prisma.userReport.count.mockResolvedValue(2);
    const service = new SuspensionService(prisma as unknown as PrismaService);

    const count = await service.countStrikes('seeker-1', txOf(prisma));

    expect(count).toBe(2);
    expect(prisma.userReport.count).toHaveBeenCalledWith({
      where: { reportedUserId: 'seeker-1', status: 'APPROVED' },
    });
  });

  it('countStrikes: only reports reviewed after the last reset count', async () => {
    const prisma = makePrismaMock();
    const resetAt = new Date('2026-11-20T00:00:00.000Z');
    prisma.user.findUnique.mockResolvedValue({ lastStrikeResetAt: resetAt });
    prisma.userReport.count.mockResolvedValue(1);
    const service = new SuspensionService(prisma as unknown as PrismaService);

    const count = await service.countStrikes('seeker-1', txOf(prisma));

    expect(count).toBe(1);
    expect(prisma.userReport.count).toHaveBeenCalledWith({
      where: {
        reportedUserId: 'seeker-1',
        status: 'APPROVED',
        reviewedAt: { gt: resetAt },
      },
    });
  });

  it('applyExpiryReset: clears an expired suspension and restarts the window at the old end', async () => {
    const prisma = makePrismaMock();
    const expiredUntil = new Date(Date.now() - 1000);
    prisma.user.findUnique.mockResolvedValue({ lastStrikeResetAt: null });
    prisma.userReport.count.mockResolvedValue(2);
    prisma.user.update.mockResolvedValue({});
    prisma.suspensionHistory.create.mockResolvedValue({});
    const service = new SuspensionService(prisma as unknown as PrismaService);

    const reset = await service.applyExpiryReset(
      suspendedUser({ suspendedUntil: expiredUntil }),
      txOf(prisma),
    );

    expect(reset.suspendedUntil).toBeNull();
    expect(reset.lastStrikeResetAt).toEqual(expiredUntil);
    expect(prisma.user.update).toHaveBeenCalledWith({
      where: { id: 'seeker-1' },
      data: { suspendedUntil: null, lastStrikeResetAt: expiredUntil },
    });
    // The expiry is recorded, with the strike count from BEFORE
    // the reset and the old suspension end.
    expect(prisma.suspensionHistory.create).toHaveBeenCalledWith({
      data: {
        userId: 'seeker-1',
        action: 'EXPIRED',
        reason: 'SUSPENSION_EXPIRED',
        durationDays: null,
        approvedStrikes: 2,
        suspendedUntil: expiredUntil,
        adminId: null,
        removedAt: null,
      },
    });
  });

  it('applyExpiryReset: leaves an active suspension and a never-suspended user alone, and is idempotent', async () => {
    const prisma = makePrismaMock();
    const service = new SuspensionService(prisma as unknown as PrismaService);

    const active = await service.applyExpiryReset(suspendedUser(), txOf(prisma));
    expect(active.suspendedUntil).not.toBeNull();
    const never = await service.applyExpiryReset(
      suspendedUser({ suspendedUntil: null }),
      txOf(prisma),
    );
    expect(never.suspendedUntil).toBeNull();
    expect(prisma.user.update).not.toHaveBeenCalled();

    // Second run on the already-reset shape writes nothing.
    const expiredUntil = new Date(Date.now() - 1000);
    prisma.user.update.mockResolvedValue({});
    const once = await service.applyExpiryReset(
      suspendedUser({ suspendedUntil: expiredUntil }),
      txOf(prisma),
    );
    const twice = await service.applyExpiryReset(once, txOf(prisma));
    expect(twice.suspendedUntil).toBeNull();
    expect(prisma.user.update).toHaveBeenCalledTimes(1);
    expect(prisma.suspensionHistory.create).toHaveBeenCalledTimes(1);
  });

  it('isSuspended / assertNotSuspended: only seekers inside the window, with the end time in the 403', () => {
    const service = new SuspensionService({} as unknown as PrismaService);
    const future = new Date(Date.now() + 60_000);

    expect(service.isSuspended({ id: 's', suspendedUntil: future, lastStrikeResetAt: null }, 'seeker')).toBe(true);
    expect(service.isSuspended({ id: 's', suspendedUntil: future, lastStrikeResetAt: null }, 'provider')).toBe(false);
    expect(service.isSuspended({ id: 's', suspendedUntil: future, lastStrikeResetAt: null }, 'admin')).toBe(false);
    expect(
      service.isSuspended(
        { id: 's', suspendedUntil: new Date(Date.now() - 1000), lastStrikeResetAt: null },
        'seeker',
      ),
    ).toBe(false);
    expect(service.isSuspended({ id: 's', suspendedUntil: null, lastStrikeResetAt: null }, 'seeker')).toBe(false);

    try {
      service.assertNotSuspended(
        { id: 's', suspendedUntil: future, lastStrikeResetAt: null },
        'seeker',
      );
      expect.unreachable('assertNotSuspended should have thrown');
    } catch (error) {
      expect(error).toBeInstanceOf(ForbiddenException);
      const response = (error as ForbiddenException).getResponse() as Record<string, unknown>;
      expect(response.suspendedUntil).toBe(future.toISOString());
      expect(response.message).toBe('This account is suspended because of approved reports.');
    }
    expect(() =>
      service.assertNotSuspended(
        { id: 's', suspendedUntil: future, lastStrikeResetAt: null },
        'provider',
      ),
    ).not.toThrow();
  });

  it('evaluateAfterApproval: the 3rd approval suspends for 7 days', async () => {
    const prisma = makePrismaMock();
    const before = Date.now();
    prisma.user.findUnique.mockResolvedValue(suspendedUser({ suspendedUntil: null }));
    prisma.userReport.count.mockResolvedValue(STRIKE_LIMIT);
    prisma.user.update.mockResolvedValue({});
    const service = new SuspensionService(prisma as unknown as PrismaService);

    await service.evaluateAfterApproval('seeker-1', txOf(prisma));

    expect(prisma.user.update).toHaveBeenCalledTimes(1);
    const updateArg = prisma.user.update.mock.calls[0][0] as {
      data: { suspendedUntil: Date };
    };
    const until = updateArg.data.suspendedUntil.getTime();
    expect(until - before).toBeGreaterThanOrEqual(SUSPENSION_DAYS * 24 * 60 * 60 * 1000 - 5000);
    expect(until - before).toBeLessThanOrEqual(SUSPENSION_DAYS * 24 * 60 * 60 * 1000 + 5000);
  });

  it('evaluateAfterApproval: below the limit nothing is written, and a 4th approval never extends an active suspension', async () => {
    const prisma = makePrismaMock();
    prisma.user.findUnique.mockResolvedValue(suspendedUser({ suspendedUntil: null }));
    prisma.userReport.count.mockResolvedValue(STRIKE_LIMIT - 1);
    const service = new SuspensionService(prisma as unknown as PrismaService);

    await service.evaluateAfterApproval('seeker-1', txOf(prisma));
    expect(prisma.user.update).not.toHaveBeenCalled();

    prisma.user.findUnique.mockResolvedValue(suspendedUser());
    prisma.userReport.count.mockResolvedValue(STRIKE_LIMIT + 1);
    await service.evaluateAfterApproval('seeker-1', txOf(prisma));
    expect(prisma.user.update).not.toHaveBeenCalled();
  });

  it('evaluateAfterApproval: an expired suspension resets first, then a fresh 3rd strike suspends again', async () => {
    const prisma = makePrismaMock();
    const expiredUntil = new Date(Date.now() - 1000);
    prisma.user.findUnique.mockResolvedValue(
      suspendedUser({ suspendedUntil: expiredUntil, lastStrikeResetAt: null }),
    );
    prisma.userReport.count.mockResolvedValue(STRIKE_LIMIT);
    prisma.user.update.mockResolvedValue({});
    const service = new SuspensionService(prisma as unknown as PrismaService);

    await service.evaluateAfterApproval('seeker-1', txOf(prisma));

    // One write clears the expired suspension, one sets the new one.
    expect(prisma.user.update).toHaveBeenCalledTimes(2);
    const first = prisma.user.update.mock.calls[0][0] as { data: Record<string, unknown> };
    expect(first.data).toEqual({ suspendedUntil: null, lastStrikeResetAt: expiredUntil });
    const second = prisma.user.update.mock.calls[1][0] as {
      data: { suspendedUntil: Date };
    };
    expect(second.data.suspendedUntil.getTime()).toBeGreaterThan(Date.now());
  });

  it('evaluateAfterApproval: a deleted user returns null and counts nothing', async () => {
    const prisma = makePrismaMock();
    prisma.user.findUnique.mockResolvedValue(null);
    const service = new SuspensionService(prisma as unknown as PrismaService);

    const result = await service.evaluateAfterApproval('missing', txOf(prisma));

    expect(result).toBeNull();
    expect(prisma.userReport.count).not.toHaveBeenCalled();
    expect(prisma.user.update).not.toHaveBeenCalled();
  });

  it('evaluateAfterApproval: uses the configured duration, locks the user row, and records APPLIED history', async () => {
    const prisma = makePrismaMock();
    const before = Date.now();
    prisma.user.findUnique.mockResolvedValue(suspendedUser({ suspendedUntil: null }));
    prisma.userReport.count.mockResolvedValue(STRIKE_LIMIT);
    prisma.user.update.mockResolvedValue({});
    prisma.suspensionHistory.create.mockResolvedValue({});
    prisma.platformSettings.findUnique.mockResolvedValue({
      suspensionDurationDays: 14,
      contactVisibilityDays: 30,
      updatedAt: new Date(),
      updatedBy: 'admin-1',
    });
    const service = new SuspensionService(prisma as unknown as PrismaService);

    await service.evaluateAfterApproval('seeker-1', txOf(prisma), 'admin-1');

    // The row lock ran, as a FOR UPDATE select on the user.
    expect(prisma.$queryRaw).toHaveBeenCalledTimes(1);
    const lockSql = (prisma.$queryRaw.mock.calls[0][0] as unknown as string[]).join('');
    expect(lockSql).toContain('FOR UPDATE');
    const updateArg = prisma.user.update.mock.calls[0][0] as {
      data: { suspendedUntil: Date };
    };
    const until = updateArg.data.suspendedUntil.getTime();
    expect(until - before).toBeGreaterThanOrEqual(14 * 24 * 60 * 60 * 1000 - 5000);
    expect(until - before).toBeLessThanOrEqual(14 * 24 * 60 * 60 * 1000 + 5000);
    expect(prisma.suspensionHistory.create).toHaveBeenCalledWith({
      data: {
        userId: 'seeker-1',
        action: 'APPLIED',
        reason: 'AUTOMATIC_SUSPENSION_3_STRIKES',
        durationDays: 14,
        approvedStrikes: STRIKE_LIMIT,
        suspendedUntil: updateArg.data.suspendedUntil,
        adminId: 'admin-1',
        removedAt: null,
      },
    });
  });

  it('suspensionDenial: returns denial data for a suspended seeker only, with the current duration and strike count', async () => {
    const prisma = makePrismaMock();
    prisma.user.findUnique.mockResolvedValue({ lastStrikeResetAt: null });
    prisma.userReport.count.mockResolvedValue(3);
    prisma.platformSettings.findUnique.mockResolvedValue({
      suspensionDurationDays: 10,
      contactVisibilityDays: 30,
      updatedAt: new Date(),
      updatedBy: 'admin-1',
    });
    const service = new SuspensionService(prisma as unknown as PrismaService);
    const future = new Date(Date.now() + 60_000);

    const denial = await service.suspensionDenial(
      { id: 's', suspendedUntil: future, lastStrikeResetAt: null },
      'seeker',
    );
    expect(denial).toEqual({
      reason: 'STRIKE_SUSPENSION',
      suspendedUntil: future,
      durationDays: 10,
      approvedStrikes: 3,
    });

    // Providers, admins and unsuspended seekers cost no reads.
    expect(
      await service.suspensionDenial(
        { id: 's', suspendedUntil: future, lastStrikeResetAt: null },
        'provider',
      ),
    ).toBeNull();
    expect(
      await service.suspensionDenial(
        { id: 's', suspendedUntil: null, lastStrikeResetAt: null },
        'seeker',
      ),
    ).toBeNull();
    expect(prisma.userReport.count).toHaveBeenCalledTimes(1);
  });
});
