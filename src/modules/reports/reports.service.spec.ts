import { BadRequestException, NotFoundException } from '@nestjs/common';
import { ReportsService } from './reports.service.js';
import { SuspensionService } from '../users/suspension.service.js';
import type { PrismaService } from '../../prisma/prisma.service.js';
import { createReportSchema } from './dto/create-report.dto.js';
import { reviewReportSchema } from './dto/review-report.dto.js';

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
      count: vi.fn(),
    },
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

function makeService(prisma: ReturnType<typeof makePrismaMock>) {
  return new ReportsService(
    prisma as unknown as PrismaService,
    new SuspensionService(prisma as unknown as PrismaService),
  );
}

function validDto(overrides: Record<string, unknown> = {}) {
  return {
    reporterId: PROVIDER_ID,
    reportedUserId: SEEKER_ID,
    reason: 'FRAUD',
    description: 'Took the number and never came.',
    ...overrides,
  };
}

describe('ReportsService', () => {
  it('create: files a seeker report and returns the created report', async () => {
    const prisma = makePrismaMock();
    prisma.provider.findUnique.mockResolvedValue({
      id: PROVIDER_ID,
      user: { id: PROVIDER_USER_ID },
    });
    prisma.user.findUnique.mockResolvedValue({ id: SEEKER_ID, role: { role: 'seeker' } });
    prisma.userReport.create.mockResolvedValue(reportRow());
    const service = makeService(prisma);

    const created = await service.create(validDto());

    expect(created.status).toBe('PENDING');
    expect(created.reason).toBe('FRAUD');
    expect(created.serviceRequestId).toBeNull();
    expect(prisma.userReport.create).toHaveBeenCalledWith({
      data: {
        reporterId: PROVIDER_ID,
        reportedUserId: SEEKER_ID,
        reason: 'FRAUD',
        description: 'Took the number and never came.',
        evidenceUrl: null,
        targetType: 'SEEKER',
        serviceRequestId: null,
      },
    });
  });

  it('create: files a service-request report when the booking belongs to the reported seeker', async () => {
    const prisma = makePrismaMock();
    prisma.provider.findUnique.mockResolvedValue({
      id: PROVIDER_ID,
      user: { id: PROVIDER_USER_ID },
    });
    prisma.user.findUnique.mockResolvedValue({ id: SEEKER_ID, role: { role: 'seeker' } });
    prisma.booking.findUnique.mockResolvedValue({ id: BOOKING_ID, seekerId: SEEKER_ID });
    prisma.userReport.create.mockResolvedValue(
      reportRow({ targetType: 'SERVICE_REQUEST', serviceRequestId: BOOKING_ID }),
    );
    const service = makeService(prisma);

    const created = await service.create(
      validDto({ targetType: 'SERVICE_REQUEST', serviceRequestId: BOOKING_ID }),
    );

    expect(created.targetType).toBe('SERVICE_REQUEST');
    expect(created.serviceRequestId).toBe(BOOKING_ID);
  });

  it('create: 404s on an unknown reporter, reported user, or booking', async () => {
    const prisma = makePrismaMock();
    prisma.provider.findUnique.mockResolvedValue(null);
    const service = makeService(prisma);

    await expect(service.create(validDto())).rejects.toBeInstanceOf(NotFoundException);

    prisma.provider.findUnique.mockResolvedValue({
      id: PROVIDER_ID,
      user: { id: PROVIDER_USER_ID },
    });
    prisma.user.findUnique.mockResolvedValue(null);
    await expect(service.create(validDto())).rejects.toBeInstanceOf(NotFoundException);

    prisma.user.findUnique.mockResolvedValue({ id: SEEKER_ID, role: { role: 'seeker' } });
    prisma.booking.findUnique.mockResolvedValue(null);
    await expect(
      service.create(validDto({ targetType: 'SERVICE_REQUEST', serviceRequestId: BOOKING_ID })),
    ).rejects.toBeInstanceOf(NotFoundException);
    expect(prisma.userReport.create).not.toHaveBeenCalled();
  });

  it('create: rejects a non-seeker reported user, a self-report, and a booking of another seeker', async () => {
    const prisma = makePrismaMock();
    prisma.provider.findUnique.mockResolvedValue({
      id: PROVIDER_ID,
      user: { id: PROVIDER_USER_ID },
    });
    const service = makeService(prisma);

    prisma.user.findUnique.mockResolvedValue({ id: 'x', role: { role: 'provider' } });
    await expect(service.create(validDto())).rejects.toBeInstanceOf(BadRequestException);

    prisma.user.findUnique.mockResolvedValue({ id: SEEKER_ID, role: { role: 'seeker' } });
    prisma.provider.findUnique.mockResolvedValue({
      id: PROVIDER_ID,
      user: { id: SEEKER_ID },
    });
    await expect(service.create(validDto())).rejects.toBeInstanceOf(BadRequestException);

    prisma.provider.findUnique.mockResolvedValue({
      id: PROVIDER_ID,
      user: { id: PROVIDER_USER_ID },
    });
    prisma.booking.findUnique.mockResolvedValue({ id: BOOKING_ID, seekerId: 'other-seeker' });
    await expect(
      service.create(validDto({ targetType: 'SERVICE_REQUEST', serviceRequestId: BOOKING_ID })),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(prisma.userReport.create).not.toHaveBeenCalled();
  });

  it('create: rejects a SERVICE_REQUEST report without a booking and a SEEKER report with one', async () => {
    const prisma = makePrismaMock();
    prisma.provider.findUnique.mockResolvedValue({
      id: PROVIDER_ID,
      user: { id: PROVIDER_USER_ID },
    });
    prisma.user.findUnique.mockResolvedValue({ id: SEEKER_ID, role: { role: 'seeker' } });
    const service = makeService(prisma);

    await expect(
      service.create(validDto({ targetType: 'SERVICE_REQUEST' })),
    ).rejects.toBeInstanceOf(BadRequestException);
    await expect(
      service.create(validDto({ serviceRequestId: BOOKING_ID })),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(prisma.userReport.create).not.toHaveBeenCalled();
  });

  it('createReportSchema: validates reason, description, evidenceUrl, and the target rules', () => {
    const valid = validDto();
    expect(createReportSchema.safeParse(valid).success).toBe(true);
    expect(createReportSchema.safeParse({ ...valid, targetType: undefined }).success).toBe(true);
    expect(
      createReportSchema.safeParse({
        ...valid,
        evidenceUrl: 'data:image/jpeg;base64,/9j/abc',
      }).success,
    ).toBe(true);
    expect(
      createReportSchema.safeParse({ ...valid, evidenceUrl: 'https://example.com/photo.jpg' })
        .success,
    ).toBe(true);

    expect(createReportSchema.safeParse({ ...valid, reason: 'RUDE' }).success).toBe(false);
    expect(createReportSchema.safeParse({ ...valid, description: '   ' }).success).toBe(false);
    expect(
      createReportSchema.safeParse({ ...valid, description: 'x'.repeat(1001) }).success,
    ).toBe(false);
    expect(
      createReportSchema.safeParse({ ...valid, evidenceUrl: 'ftp://example.com/x' }).success,
    ).toBe(false);
    expect(
      createReportSchema.safeParse({ ...valid, evidenceUrl: 'data:application/pdf;base64,abc' })
        .success,
    ).toBe(false);
    expect(
      createReportSchema.safeParse({ ...valid, evidenceUrl: 'x'.repeat(2_000_001) }).success,
    ).toBe(false);
    expect(
      createReportSchema.safeParse({ ...valid, targetType: 'SERVICE_REQUEST' }).success,
    ).toBe(false);
    expect(
      createReportSchema.safeParse({
        ...valid,
        targetType: 'SEEKER',
        serviceRequestId: BOOKING_ID,
      }).success,
    ).toBe(false);
    expect(
      createReportSchema.safeParse({ ...valid, reporterId: 'not-a-uuid' }).success,
    ).toBe(false);
  });

  it('reviewReportSchema: rejects a decision other than APPROVED or REJECTED', () => {
    expect(reviewReportSchema.safeParse({ adminId: ADMIN_ID, decision: 'APPROVED' }).success).toBe(
      true,
    );
    expect(reviewReportSchema.safeParse({ adminId: ADMIN_ID, decision: 'UPHELD' }).success).toBe(
      false,
    );
    expect(reviewReportSchema.safeParse({ decision: 'APPROVED' }).success).toBe(false);
  });
});
