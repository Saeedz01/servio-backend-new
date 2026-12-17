import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  NotFoundException,
} from '@nestjs/common';
import { ReportsService } from './reports.service.js';
import { SuspensionService } from '../users/suspension.service.js';
import { listReportsSchema } from './dto/list-reports.dto.js';
import type { PrismaService } from '../../prisma/prisma.service.js';

// A fake PrismaService: every database method is a vi.fn() the test
// controls. No real database is touched. The real SuspensionService
// runs against the same mock, so strike counting and suspension
// writes are exercised, not stubbed away.
function makePrismaMock() {
  return {
    provider: { findUnique: vi.fn() },
    user: { findUnique: vi.fn(), update: vi.fn() },
    booking: { findUnique: vi.fn() },
    userReport: {
      create: vi.fn(),
      findMany: vi.fn(),
      findUnique: vi.fn(),
      update: vi.fn(),
      updateMany: vi.fn().mockResolvedValue({ count: 1 }),
      count: vi.fn(),
    },
    suspensionHistory: { create: vi.fn() },
    platformSettings: { findUnique: vi.fn().mockResolvedValue(null) },
    $queryRaw: vi.fn(),
    $transaction: vi.fn(),
  };
}

const SEEKER_ID = '22222222-2222-4222-8222-222222222222';
const PROVIDER_ID = '11111111-1111-4111-8111-111111111111';
const PROVIDER_USER_ID = '33333333-3333-4333-8333-333333333333';
const ADMIN_ID = '44444444-4444-4444-8444-444444444444';
const BOOKING_ID = '55555555-5555-4555-8555-555555555555';
function reportRow(overrides: Record<string, unknown> = {}) {
  return {
    id: 'report-1',
    reporterId: PROVIDER_ID,
    reportedUserId: SEEKER_ID,
    reason: 'FRAUD',
    description: 'Took the number and never came.',
    evidenceUrl: null,
    status: 'PENDING',
    reviewedBy: null,
    reviewedAt: null,
    targetType: 'SEEKER',
    serviceRequestId: null,
    createdAt: new Date('2026-12-01T00:00:00.000Z'),
    updatedAt: new Date('2026-12-01T00:00:00.000Z'),
    ...overrides,
  };
}

function detailRow(overrides: Record<string, unknown> = {}) {
  return {
    ...reportRow(),
    reporter: { id: PROVIDER_ID, user: { name: 'Rafiq Ahmed' } },
    reportedUser: {
      id: SEEKER_ID,
      name: 'Ayesha',
      phone: '0300-1111111',
      role: { role: 'seeker' },
    },
    serviceRequest: null,
    ...overrides,
  };
}

// Answers user lookups by id: the admin, the reported seeker, and
// the reporter's own user row, so admin checks and strike counts
// can be exercised without sequencing mockResolvedValueOnce calls.
function userLookupMock() {
  return async ({ where }: { where: { id: string } }) => {
    if (where.id === ADMIN_ID) {
      return {
        id: ADMIN_ID,
        role: { role: 'admin' },
        suspendedUntil: null,
        lastStrikeResetAt: null,
      };
    }
    if (where.id === SEEKER_ID) {
      return {
        id: SEEKER_ID,
        role: { role: 'seeker' },
        suspendedUntil: null,
        lastStrikeResetAt: null,
      };
    }
    if (where.id === PROVIDER_USER_ID) {
      return { id: PROVIDER_USER_ID, role: { role: 'provider' } };
    }
    return null;
  };
}

function makeService(prisma: ReturnType<typeof makePrismaMock>) {
  return new ReportsService(
    prisma as unknown as PrismaService,
    new SuspensionService(prisma as unknown as PrismaService),
  );
}

describe('ReportsService review', () => {
  it('findAll: requires an admin, filters by status, and includes strike context', async () => {
    const prisma = makePrismaMock();
    prisma.user.findUnique.mockImplementation(userLookupMock());
    prisma.userReport.findMany.mockResolvedValue([detailRow()]);
    prisma.userReport.count.mockResolvedValue(0);
    const service = makeService(prisma);

    await expect(service.findAll({ adminId: SEEKER_ID })).rejects.toBeInstanceOf(
      ForbiddenException,
    );
    await expect(service.findAll({ adminId: 'missing-admin' })).rejects.toBeInstanceOf(
      ForbiddenException,
    );

    const items = await service.findAll({ adminId: ADMIN_ID, status: 'PENDING' });

    expect(items).toHaveLength(1);
    expect(items[0].reporter).toEqual({ providerId: PROVIDER_ID, name: 'Rafiq Ahmed' });
    expect(items[0].reportedUser).toEqual({
      id: SEEKER_ID,
      name: 'Ayesha',
      phone: '0300-1111111',
      role: 'seeker',
    });
    expect(items[0].booking).toBeNull();
    expect(items[0].strikeContext.approvedStrikes).toBe(0);
    expect(items[0].strikeContext.suspendedUntil).toBeNull();
    expect(items[0].strikeContext.suspensionDurationDays).toBe(7);
    expect(prisma.userReport.findMany).toHaveBeenCalledWith({
      where: { status: 'PENDING' },
      include: expect.anything(),
      orderBy: { createdAt: 'desc' },
    });
  });

  it('findAll: a reporter sees ONLY their own reports, in the same shape as the admin list', async () => {
    const prisma = makePrismaMock();
    const OTHER_PROVIDER_ID = '66666666-6666-4666-8666-666666666666';
    prisma.user.findUnique.mockImplementation(userLookupMock());
    prisma.provider.findUnique.mockResolvedValue({ id: PROVIDER_ID });
    prisma.userReport.findMany.mockResolvedValue([
      detailRow(),
      detailRow({ id: 'report-2', reporterId: PROVIDER_ID, status: 'APPROVED' }),
    ]);
    prisma.userReport.count.mockResolvedValue(0);
    const service = makeService(prisma);

    const items = await service.findAll({ reporterId: PROVIDER_ID });

    expect(items).toHaveLength(2);
    expect(items[0].reporter).toEqual({ providerId: PROVIDER_ID, name: 'Rafiq Ahmed' });
    expect(items[0].strikeContext.approvedStrikes).toBe(0);
    // Same keys as the admin list, but the reported seeker's
    // phone is masked: a report must not reveal it outside the
    // unlock. (The admin test above asserts the real number.)
    expect(items[0].reportedUser.phone).toBe('masked');
    // The query itself is filtered strictly by the caller's id:
    // another reporter's rows can never reach this path.
    expect(prisma.userReport.findMany).toHaveBeenCalledWith({
      where: { reporterId: PROVIDER_ID, status: undefined },
      include: expect.anything(),
      orderBy: { createdAt: 'desc' },
    });

    // A different reporter gets a different filter, and the admin
    // check is never consulted on the reporter path.
    prisma.provider.findUnique.mockResolvedValue({ id: OTHER_PROVIDER_ID });
    prisma.userReport.findMany.mockResolvedValue([]);
    await service.findAll({ reporterId: OTHER_PROVIDER_ID, status: 'APPROVED' });
    expect(prisma.userReport.findMany).toHaveBeenLastCalledWith({
      where: { reporterId: OTHER_PROVIDER_ID, status: 'APPROVED' },
      include: expect.anything(),
      orderBy: { createdAt: 'desc' },
    });
  });

  it('findAll: reporter path 404s an unknown reporter and rejects both/neither identity', async () => {
    const prisma = makePrismaMock();
    prisma.provider.findUnique.mockResolvedValue(null);
    const service = makeService(prisma);

    await expect(service.findAll({ reporterId: PROVIDER_ID })).rejects.toBeInstanceOf(
      NotFoundException,
    );
    expect(prisma.userReport.findMany).not.toHaveBeenCalled();

    prisma.provider.findUnique.mockResolvedValue({ id: PROVIDER_ID });
    await expect(
      service.findAll({ adminId: ADMIN_ID, reporterId: PROVIDER_ID }),
    ).rejects.toBeInstanceOf(BadRequestException);
    await expect(service.findAll({})).rejects.toBeInstanceOf(ForbiddenException);
    expect(prisma.userReport.findMany).not.toHaveBeenCalled();
  });

  it('listReportsSchema: requires exactly one of adminId or reporterId', () => {
    expect(listReportsSchema.safeParse({ adminId: ADMIN_ID }).success).toBe(true);
    expect(listReportsSchema.safeParse({ reporterId: PROVIDER_ID }).success).toBe(true);
    expect(
      listReportsSchema.safeParse({ reporterId: PROVIDER_ID, status: 'PENDING' }).success,
    ).toBe(true);
    expect(listReportsSchema.safeParse({}).success).toBe(false);
    expect(
      listReportsSchema.safeParse({ adminId: ADMIN_ID, reporterId: PROVIDER_ID }).success,
    ).toBe(false);
    expect(listReportsSchema.safeParse({ reporterId: 'not-a-uuid' }).success).toBe(false);
  });

  it('findAll: strike context carries the configured suspension duration', async () => {
    const prisma = makePrismaMock();
    prisma.user.findUnique.mockImplementation(userLookupMock());
    prisma.userReport.findMany.mockResolvedValue([detailRow()]);
    prisma.userReport.count.mockResolvedValue(1);
    prisma.platformSettings.findUnique.mockResolvedValue({
      suspensionDurationDays: 21,
      contactVisibilityDays: 30,
      updatedAt: new Date(),
      updatedBy: ADMIN_ID,
    });
    const service = makeService(prisma);

    const items = await service.findAll({ adminId: ADMIN_ID });

    expect(items[0].strikeContext.suspensionDurationDays).toBe(21);
    expect(items[0].strikeContext.approvedStrikes).toBe(1);
  });

  it('findAll: includes booking details for a SERVICE_REQUEST report', async () => {
    const prisma = makePrismaMock();
    prisma.user.findUnique.mockImplementation(userLookupMock());
    prisma.userReport.findMany.mockResolvedValue([
      detailRow({
        targetType: 'SERVICE_REQUEST',
        serviceRequestId: BOOKING_ID,
        serviceRequest: {
          id: BOOKING_ID,
          seekerId: SEEKER_ID,
          status: 'ACCEPTED',
          seeker: { id: SEEKER_ID, name: 'Ayesha' },
          service: { title: 'Fan work', description: 'Ceiling fan repair' },
        },
      }),
    ]);
    const service = makeService(prisma);

    const items = await service.findAll({ adminId: ADMIN_ID });

    expect(items[0].booking).toEqual({
      id: BOOKING_ID,
      title: 'Fan work',
      description: 'Ceiling fan repair',
      status: 'ACCEPTED',
      seekerId: SEEKER_ID,
      seekerName: 'Ayesha',
    });
  });

  it('findOne: 404s on a missing report, 403s a non-admin, and lists previous reports', async () => {
    const prisma = makePrismaMock();
    prisma.userReport.findUnique.mockResolvedValue(null);
    const service = makeService(prisma);

    await expect(service.findOne('missing', ADMIN_ID)).rejects.toBeInstanceOf(NotFoundException);

    prisma.userReport.findUnique.mockResolvedValue(detailRow());
    await expect(service.findOne('report-1', SEEKER_ID)).rejects.toBeInstanceOf(
      ForbiddenException,
    );

    prisma.user.findUnique.mockImplementation(userLookupMock());
    prisma.userReport.findMany.mockResolvedValue([reportRow({ id: 'report-0', status: 'REJECTED' })]);
    const detail = await service.findOne('report-1', ADMIN_ID);

    expect(detail.id).toBe('report-1');
    expect(detail.previousReports).toHaveLength(1);
    expect(detail.previousReports[0].id).toBe('report-0');
    expect(detail.previousReports[0].status).toBe('REJECTED');
    expect(prisma.userReport.findMany).toHaveBeenCalledWith({
      where: { reportedUserId: SEEKER_ID, id: { not: 'report-1' } },
      orderBy: { createdAt: 'desc' },
    });
  });

  it('review: approving sets reviewer and time, and suspends on the 3rd approved strike in the same transaction', async () => {
    const prisma = makePrismaMock();
    prisma.userReport.findUnique.mockResolvedValue(reportRow());
    prisma.user.findUnique.mockImplementation(userLookupMock());
    prisma.userReport.count.mockResolvedValue(3);
    prisma.userReport.update.mockResolvedValue(
      reportRow({ status: 'APPROVED', reviewedBy: ADMIN_ID, reviewedAt: new Date() }),
    );
    prisma.user.update.mockResolvedValue({});
    prisma.$transaction.mockImplementation((cb: (tx: unknown) => unknown) => cb(prisma));
    const service = makeService(prisma);

    const reviewed = await service.review('report-1', { adminId: ADMIN_ID, decision: 'APPROVED' });

    expect(reviewed.status).toBe('APPROVED');
    expect(reviewed.reviewedBy).toBe(ADMIN_ID);
    expect(reviewed.reviewedAt).not.toBeNull();
    expect(prisma.$transaction).toHaveBeenCalledTimes(1);
    // The report is CLAIMED atomically inside the transaction:
    // only a row still PENDING is decided.
    expect(prisma.userReport.updateMany).toHaveBeenCalledWith({
      where: { id: 'report-1', status: 'PENDING' },
      data: { status: 'APPROVED', reviewedBy: ADMIN_ID, reviewedAt: expect.any(Date) },
    });
    // The suspension write happened inside the same transaction.
    expect(prisma.user.update).toHaveBeenCalledWith({
      where: { id: SEEKER_ID },
      data: { suspendedUntil: expect.any(Date) },
    });
    // And an APPLIED history row was recorded with the reviewer.
    expect(prisma.suspensionHistory.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        userId: SEEKER_ID,
        action: 'APPLIED',
        reason: 'AUTOMATIC_SUSPENSION_3_STRIKES',
        durationDays: 7,
        approvedStrikes: 3,
        adminId: ADMIN_ID,
      }),
    });
  });

  it('review: a concurrent review that already decided the report claims nothing and gets a 409', async () => {
    const prisma = makePrismaMock();
    prisma.userReport.findUnique.mockResolvedValue(reportRow());
    prisma.user.findUnique.mockImplementation(userLookupMock());
    prisma.userReport.updateMany.mockResolvedValue({ count: 0 });
    prisma.$transaction.mockImplementation((cb: (tx: unknown) => unknown) => cb(prisma));
    const service = makeService(prisma);

    await expect(
      service.review('report-1', { adminId: ADMIN_ID, decision: 'APPROVED' }),
    ).rejects.toBeInstanceOf(ConflictException);
    expect(prisma.userReport.count).not.toHaveBeenCalled();
    expect(prisma.user.update).not.toHaveBeenCalled();
    expect(prisma.suspensionHistory.create).not.toHaveBeenCalled();
  });

  it('review: rejecting changes only the status and creates no strike', async () => {
    const prisma = makePrismaMock();
    prisma.userReport.findUnique.mockResolvedValue(reportRow());
    prisma.user.findUnique.mockImplementation(userLookupMock());
    prisma.userReport.update.mockResolvedValue(
      reportRow({ status: 'REJECTED', reviewedBy: ADMIN_ID, reviewedAt: new Date() }),
    );
    prisma.$transaction.mockImplementation((cb: (tx: unknown) => unknown) => cb(prisma));
    const service = makeService(prisma);

    const reviewed = await service.review('report-1', { adminId: ADMIN_ID, decision: 'REJECTED' });

    expect(reviewed.status).toBe('REJECTED');
    expect(prisma.userReport.count).not.toHaveBeenCalled();
    expect(prisma.user.update).not.toHaveBeenCalled();
  });

  it('review: a second decision is a 409 and counts the report only once', async () => {
    const prisma = makePrismaMock();
    prisma.userReport.findUnique.mockResolvedValue(reportRow());
    prisma.user.findUnique.mockImplementation(userLookupMock());
    prisma.userReport.count.mockResolvedValue(1);
    prisma.userReport.update.mockResolvedValue(
      reportRow({ status: 'APPROVED', reviewedBy: ADMIN_ID, reviewedAt: new Date() }),
    );
    prisma.$transaction.mockImplementation((cb: (tx: unknown) => unknown) => cb(prisma));
    const service = makeService(prisma);

    await service.review('report-1', { adminId: ADMIN_ID, decision: 'APPROVED' });

    prisma.userReport.findUnique.mockResolvedValue(
      reportRow({ status: 'APPROVED', reviewedBy: ADMIN_ID }),
    );
    await expect(
      service.review('report-1', { adminId: ADMIN_ID, decision: 'REJECTED' }),
    ).rejects.toBeInstanceOf(ConflictException);
    expect(prisma.$transaction).toHaveBeenCalledTimes(1);
    expect(prisma.userReport.count).toHaveBeenCalledTimes(1);
  });

  it('review: 404s on a missing report and 403s a non-admin, writing nothing', async () => {
    const prisma = makePrismaMock();
    prisma.userReport.findUnique.mockResolvedValue(null);
    const service = makeService(prisma);

    await expect(
      service.review('missing', { adminId: ADMIN_ID, decision: 'APPROVED' }),
    ).rejects.toBeInstanceOf(NotFoundException);

    prisma.userReport.findUnique.mockResolvedValue(reportRow());
    prisma.user.findUnique.mockImplementation(userLookupMock());
    await expect(
      service.review('report-1', { adminId: SEEKER_ID, decision: 'APPROVED' }),
    ).rejects.toBeInstanceOf(ForbiddenException);
    expect(prisma.$transaction).not.toHaveBeenCalled();
    expect(prisma.userReport.update).not.toHaveBeenCalled();
  });

  it('findAll: My reports never errors for a known user — seeker gets [], provider user id resolves', async () => {
    const prisma = makePrismaMock();
    prisma.user.findUnique.mockImplementation(userLookupMock());
    prisma.userReport.count.mockResolvedValue(0);
    const service = makeService(prisma);

    // Seeker passes their user id: no provider row, no reports, 200 [].
    prisma.provider.findUnique.mockResolvedValue(null);
    await expect(service.findAll({ reporterId: SEEKER_ID })).resolves.toEqual([]);
    expect(prisma.userReport.findMany).not.toHaveBeenCalled();

    // Provider passes their USER id instead of the provider-row id:
    // resolved to the provider row and filtered by it.
    prisma.provider.findUnique.mockImplementation(
      async ({ where }: { where: { id?: string; userId?: string } }) =>
        where.userId === PROVIDER_USER_ID ? { id: PROVIDER_ID } : null,
    );
    prisma.userReport.findMany.mockResolvedValue([detailRow()]);
    const items = await service.findAll({ reporterId: PROVIDER_USER_ID });
    expect(items).toHaveLength(1);
    expect(prisma.userReport.findMany).toHaveBeenCalledWith({
      where: { reporterId: PROVIDER_ID, status: undefined },
      include: expect.anything(),
      orderBy: { createdAt: 'desc' },
    });

    // Provider with no reports yet: empty list, not an error.
    prisma.provider.findUnique.mockResolvedValue({ id: PROVIDER_ID });
    prisma.userReport.findMany.mockResolvedValue([]);
    await expect(service.findAll({ reporterId: PROVIDER_ID })).resolves.toEqual([]);
  });
});
