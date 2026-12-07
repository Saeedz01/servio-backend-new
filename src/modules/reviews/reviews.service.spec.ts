import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  NotFoundException,
} from '@nestjs/common';
import { ReviewsService } from './reviews.service.js';
import type { PrismaService } from '../../prisma/prisma.service.js';
import { createReviewSchema } from './dto/create-review.dto.js';

// A fake PrismaService: every database method is a vi.fn() the test
// controls. No real database is touched.
function makePrismaMock() {
  return {
    provider: { findUnique: vi.fn() },
    user: { findUnique: vi.fn(), update: vi.fn() },
    booking: { findUnique: vi.fn() },
    job: { findUnique: vi.fn() },
    bid: { findFirst: vi.fn() },
    review: { create: vi.fn(), findMany: vi.fn(), findUnique: vi.fn(), update: vi.fn() },
    reviewHelpfulVote: { findUnique: vi.fn(), create: vi.fn() },
    userReport: { count: vi.fn().mockResolvedValue(0) },
    suspensionHistory: { create: vi.fn() },
    platformSettings: { findUnique: vi.fn().mockResolvedValue(null) },
    $transaction: vi.fn(),
  };
}

function reviewRow(overrides: Record<string, unknown> = {}) {
  return {
    id: 'review-1',
    providerId: 'provider-1',
    seekerId: 'seeker-1',
    bookingId: 'booking-1',
    jobId: null,
    statement: 'Great work, on time.',
    ratingStar: 5,
    helpfulCount: 0,
    createdAt: new Date(),
    updatedAt: new Date(),
    seeker: { id: 'seeker-1', name: 'Ayesha' },
    ...overrides,
  };
}

function acceptedBooking(overrides: Record<string, unknown> = {}) {
  return {
    id: 'booking-1',
    seekerId: 'seeker-1',
    status: 'ACCEPTED',
    contactUnlocked: true,
    service: { providerId: 'provider-1' },
    ...overrides,
  };
}

function baseDto(overrides: Record<string, unknown> = {}) {
  return {
    providerId: 'provider-1',
    seekerId: 'seeker-1',
    bookingId: 'booking-1',
    statement: 'Great work, on time.',
    ratingStar: 5,
    ...overrides,
  };
}

describe('ReviewsService', () => {
  it('create: allows a review for an accepted (unlocked) booking', async () => {
    const prisma = makePrismaMock();
    prisma.provider.findUnique.mockResolvedValue({ id: 'provider-1' });
    prisma.user.findUnique.mockResolvedValue({ id: 'seeker-1', role: { role: 'seeker' }, suspendedUntil: null, lastStrikeResetAt: null });
    prisma.booking.findUnique.mockResolvedValue(acceptedBooking());
    prisma.review.create.mockResolvedValue(reviewRow());
    const service = new ReviewsService(prisma as unknown as PrismaService);

    const created = await service.create(baseDto());

    expect(created.statement).toBe('Great work, on time.');
    expect(created.ratingStar).toBe(5);
    expect(created.helpfulCount).toBe(0);
    expect(created.seeker.name).toBe('Ayesha');
    expect(created.bookingId).toBe('booking-1');
    expect(created.jobId).toBeNull();
  });

  it('create: denies a pending booking, an unrelated seeker, and a booking of another provider', async () => {
    const prisma = makePrismaMock();
    prisma.provider.findUnique.mockResolvedValue({ id: 'provider-1' });
    prisma.user.findUnique.mockResolvedValue({ id: 'seeker-1', role: { role: 'seeker' }, suspendedUntil: null, lastStrikeResetAt: null });
    const service = new ReviewsService(prisma as unknown as PrismaService);

    prisma.booking.findUnique.mockResolvedValue(
      acceptedBooking({ status: 'PENDING', contactUnlocked: false }),
    );
    await expect(service.create(baseDto())).rejects.toBeInstanceOf(ForbiddenException);

    prisma.booking.findUnique.mockResolvedValue(acceptedBooking({ seekerId: 'seeker-2' }));
    await expect(service.create(baseDto())).rejects.toBeInstanceOf(ForbiddenException);

    prisma.booking.findUnique.mockResolvedValue(
      acceptedBooking({ service: { providerId: 'provider-2' } }),
    );
    await expect(service.create(baseDto())).rejects.toBeInstanceOf(ForbiddenException);

    expect(prisma.review.create).not.toHaveBeenCalled();
  });

  it('create: allows a review for a job whose bid was awarded, denies a non-awarded bid', async () => {
    const prisma = makePrismaMock();
    prisma.provider.findUnique.mockResolvedValue({ id: 'provider-1' });
    prisma.user.findUnique.mockResolvedValue({ id: 'seeker-1', role: { role: 'seeker' }, suspendedUntil: null, lastStrikeResetAt: null });
    prisma.job.findUnique.mockResolvedValue({ id: 'job-1', seekerId: 'seeker-1' });
    prisma.bid.findFirst.mockResolvedValue({ id: 'bid-1', status: 'ACCEPTED' });
    prisma.review.create.mockResolvedValue(reviewRow({ bookingId: null, jobId: 'job-1' }));
    const service = new ReviewsService(prisma as unknown as PrismaService);

    const created = await service.create({
      providerId: 'provider-1',
      seekerId: 'seeker-1',
      jobId: 'job-1',
      statement: 'Fixed it properly.',
      ratingStar: 4,
    });
    expect(created.jobId).toBe('job-1');
    expect(created.bookingId).toBeNull();
    expect(prisma.bid.findFirst).toHaveBeenCalledWith({
      where: { jobId: 'job-1', providerId: 'provider-1', status: 'ACCEPTED' },
    });

    prisma.bid.findFirst.mockResolvedValue({ id: 'bid-1', status: 'PENDING' });
    await expect(
      service.create({
        providerId: 'provider-1',
        seekerId: 'seeker-1',
        jobId: 'job-1',
        statement: 'Too early.',
        ratingStar: 3,
      }),
    ).rejects.toBeInstanceOf(ForbiddenException);

    prisma.bid.findFirst.mockResolvedValue(null);
    await expect(
      service.create({
        providerId: 'provider-1',
        seekerId: 'seeker-1',
        jobId: 'job-1',
        statement: 'No bid.',
        ratingStar: 3,
      }),
    ).rejects.toBeInstanceOf(ForbiddenException);

    prisma.job.findUnique.mockResolvedValue({ id: 'job-1', seekerId: 'seeker-2' });
    prisma.bid.findFirst.mockResolvedValue({ id: 'bid-1', status: 'ACCEPTED' });
    await expect(
      service.create({
        providerId: 'provider-1',
        seekerId: 'seeker-1',
        jobId: 'job-1',
        statement: 'Not my job.',
        ratingStar: 3,
      }),
    ).rejects.toBeInstanceOf(ForbiddenException);
  });

  it('create: 404s on an unknown provider, seeker, booking, or job', async () => {
    const prisma = makePrismaMock();
    prisma.provider.findUnique.mockResolvedValue(null);
    const service = new ReviewsService(prisma as unknown as PrismaService);

    await expect(service.create(baseDto())).rejects.toBeInstanceOf(NotFoundException);

    prisma.provider.findUnique.mockResolvedValue({ id: 'provider-1' });
    prisma.user.findUnique.mockResolvedValue(null);
    await expect(service.create(baseDto())).rejects.toBeInstanceOf(NotFoundException);

    prisma.user.findUnique.mockResolvedValue({ id: 'seeker-1', role: { role: 'seeker' }, suspendedUntil: null, lastStrikeResetAt: null });
    prisma.booking.findUnique.mockResolvedValue(null);
    await expect(service.create(baseDto())).rejects.toBeInstanceOf(NotFoundException);

    prisma.job.findUnique.mockResolvedValue(null);
    await expect(
      service.create({
        providerId: 'provider-1',
        seekerId: 'seeker-1',
        jobId: 'missing',
        statement: 'x',
        ratingStar: 5,
      }),
    ).rejects.toBeInstanceOf(NotFoundException);
  });

  it('create: requires exactly one context and surfaces a duplicate context as a conflict', async () => {
    const prisma = makePrismaMock();
    prisma.provider.findUnique.mockResolvedValue({ id: 'provider-1' });
    prisma.user.findUnique.mockResolvedValue({ id: 'seeker-1', role: { role: 'seeker' }, suspendedUntil: null, lastStrikeResetAt: null });
    const service = new ReviewsService(prisma as unknown as PrismaService);

    await expect(
      service.create({
        providerId: 'provider-1',
        seekerId: 'seeker-1',
        statement: 'No context.',
        ratingStar: 5,
      }),
    ).rejects.toBeInstanceOf(BadRequestException);
    await expect(
      service.create(baseDto({ jobId: 'job-1' })),
    ).rejects.toBeInstanceOf(BadRequestException);

    prisma.booking.findUnique.mockResolvedValue(acceptedBooking());
    prisma.review.create.mockRejectedValue({ code: 'P2002' });
    await expect(service.create(baseDto())).rejects.toBeInstanceOf(ConflictException);
  });

  it('findForProvider: returns reviews with the average rating and total', async () => {
    const prisma = makePrismaMock();
    prisma.provider.findUnique.mockResolvedValue({ id: 'provider-1' });
    prisma.review.findMany.mockResolvedValue([
      reviewRow({ id: 'review-1', ratingStar: 5 }),
      reviewRow({ id: 'review-2', ratingStar: 4 }),
      reviewRow({ id: 'review-3', ratingStar: 3 }),
    ]);
    const service = new ReviewsService(prisma as unknown as PrismaService);

    const result = await service.findForProvider('provider-1');

    expect(result.total).toBe(3);
    expect(result.averageRating).toBe(4);
    expect(result.reviews).toHaveLength(3);

    prisma.review.findMany.mockResolvedValue([
      reviewRow({ id: 'review-1', ratingStar: 5 }),
      reviewRow({ id: 'review-2', ratingStar: 4 }),
    ]);
    const half = await service.findForProvider('provider-1');
    expect(half.averageRating).toBe(4.5);
    expect(half.total).toBe(2);

    prisma.review.findMany.mockResolvedValue([]);
    const empty = await service.findForProvider('provider-1');
    expect(empty.averageRating).toBe(0);
    expect(empty.total).toBe(0);

    prisma.provider.findUnique.mockResolvedValue(null);
    await expect(service.findForProvider('missing')).rejects.toBeInstanceOf(NotFoundException);
  });

  it('helpful: a new vote increments once, a repeat vote by the same seeker is a no-op', async () => {
    const prisma = makePrismaMock();
    prisma.review.findUnique.mockResolvedValue(reviewRow());
    prisma.user.findUnique.mockResolvedValue({
      id: 'seeker-2',
      role: { role: 'seeker' },
      suspendedUntil: null,
      lastStrikeResetAt: null,
    });
    prisma.reviewHelpfulVote.findUnique.mockResolvedValue(null);
    prisma.reviewHelpfulVote.create.mockResolvedValue({ id: 'vote-1' });
    prisma.review.update.mockResolvedValue(reviewRow({ helpfulCount: 1 }));
    prisma.$transaction.mockImplementation((cb: (tx: unknown) => unknown) => cb(prisma));
    const service = new ReviewsService(prisma as unknown as PrismaService);

    const voted = await service.helpful('review-1', { seekerId: 'seeker-2' });

    expect(voted.helpfulCount).toBe(1);
    expect(prisma.reviewHelpfulVote.create).toHaveBeenCalledWith({
      data: { reviewId: 'review-1', seekerId: 'seeker-2' },
    });
    expect(prisma.review.update).toHaveBeenCalledWith({
      where: { id: 'review-1' },
      data: { helpfulCount: { increment: 1 } },
      include: { seeker: { select: { id: true, name: true } } },
    });

    prisma.reviewHelpfulVote.findUnique.mockResolvedValue({ id: 'vote-1' });
    prisma.review.findUnique.mockResolvedValue(reviewRow({ helpfulCount: 1 }));
    const again = await service.helpful('review-1', { seekerId: 'seeker-2' });
    expect(again.helpfulCount).toBe(1);
    expect(prisma.review.update).toHaveBeenCalledTimes(1);
  });

  it('helpful: 404s on an unknown review or seeker', async () => {
    const prisma = makePrismaMock();
    prisma.review.findUnique.mockResolvedValue(null);
    const service = new ReviewsService(prisma as unknown as PrismaService);

    await expect(service.helpful('missing', { seekerId: 'seeker-2' })).rejects.toBeInstanceOf(
      NotFoundException,
    );

    prisma.review.findUnique.mockResolvedValue(reviewRow());
    prisma.user.findUnique.mockResolvedValue(null);
    await expect(service.helpful('review-1', { seekerId: 'missing' })).rejects.toBeInstanceOf(
      NotFoundException,
    );
  });

  it('createReviewSchema: rejects bad ratings, an empty statement, and a missing/double context', () => {
    // Real UUIDs: the schema validates id formats, unlike the
    // service-level tests above, which bypass the Zod pipe.
    const valid = {
      providerId: '11111111-1111-4111-8111-111111111111',
      seekerId: '22222222-2222-4222-8222-222222222222',
      bookingId: '33333333-3333-4333-8333-333333333333',
      statement: 'Great work, on time.',
      ratingStar: 5,
    };
    expect(createReviewSchema.safeParse(valid).success).toBe(true);
    expect(createReviewSchema.safeParse({ ...valid, ratingStar: 0 }).success).toBe(false);
    expect(createReviewSchema.safeParse({ ...valid, ratingStar: 6 }).success).toBe(false);
    expect(createReviewSchema.safeParse({ ...valid, ratingStar: 4.5 }).success).toBe(false);
    expect(createReviewSchema.safeParse({ ...valid, statement: '   ' }).success).toBe(false);
    expect(
      createReviewSchema.safeParse({
        providerId: valid.providerId,
        seekerId: valid.seekerId,
        statement: 'x',
        ratingStar: 5,
      }).success,
    ).toBe(false);
    expect(
      createReviewSchema.safeParse({
        ...valid,
        jobId: '44444444-4444-4444-8444-444444444444',
      }).success,
    ).toBe(false);
  });

  it('create: a suspended seeker gets a 403 carrying suspendedUntil, and an expired suspension lets the review through', async () => {
    const prisma = makePrismaMock();
    prisma.provider.findUnique.mockResolvedValue({ id: 'provider-1' });
    const service = new ReviewsService(prisma as unknown as PrismaService);
    const until = new Date(Date.now() + 60_000);

    prisma.user.findUnique.mockResolvedValue({
      id: 'seeker-1',
      role: { role: 'seeker' },
      suspendedUntil: until,
      lastStrikeResetAt: null,
    });
    try {
      await service.create(baseDto());
      expect.unreachable('a suspended seeker should not create a review');
    } catch (error) {
      expect(error).toBeInstanceOf(ForbiddenException);
      const response = (error as ForbiddenException).getResponse() as Record<string, unknown>;
      expect(response.suspendedUntil).toBe(until.toISOString());
    }
    expect(prisma.review.create).not.toHaveBeenCalled();

    prisma.user.findUnique.mockResolvedValue({
      id: 'seeker-1',
      role: { role: 'seeker' },
      suspendedUntil: new Date(Date.now() - 1000),
      lastStrikeResetAt: null,
    });
    prisma.booking.findUnique.mockResolvedValue(acceptedBooking());
    prisma.review.create.mockResolvedValue(reviewRow());
    const created = await service.create(baseDto());
    expect(created.statement).toBe('Great work, on time.');
  });

  it('helpful: a suspended seeker cannot cast a new vote, but a repeat vote stays a no-op', async () => {
    const prisma = makePrismaMock();
    const until = new Date(Date.now() + 60_000);
    prisma.review.findUnique.mockResolvedValue(reviewRow());
    prisma.user.findUnique.mockResolvedValue({
      id: 'seeker-2',
      role: { role: 'seeker' },
      suspendedUntil: until,
      lastStrikeResetAt: null,
    });
    prisma.reviewHelpfulVote.findUnique.mockResolvedValue(null);
    prisma.$transaction.mockImplementation((cb: (tx: unknown) => unknown) => cb(prisma));
    const service = new ReviewsService(prisma as unknown as PrismaService);

    await expect(service.helpful('review-1', { seekerId: 'seeker-2' })).rejects.toBeInstanceOf(
      ForbiddenException,
    );
    expect(prisma.reviewHelpfulVote.create).not.toHaveBeenCalled();
    expect(prisma.$transaction).not.toHaveBeenCalled();

    // A repeat vote by the same suspended seeker writes nothing
    // and stays a no-op instead of a 403.
    prisma.reviewHelpfulVote.findUnique.mockResolvedValue({ id: 'vote-1' });
    const again = await service.helpful('review-1', { seekerId: 'seeker-2' });
    expect(again.helpfulCount).toBe(0);
  });
});
