import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
  Optional,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../../prisma/prisma.service.js';
import { SuspensionService } from '../users/suspension.service.js';
import type { CreateReviewDto } from './dto/create-review.dto.js';
import type { HelpfulVoteDto } from './dto/helpful-vote.dto.js';
import { toReviewEntity, type ReviewEntity } from './entities/review.entity.js';

// Always load the seeker together with a review, so the response
// can show who wrote it.
const reviewInclude = {
  seeker: { select: { id: true, name: true } },
} as const;

@Injectable()
export class ReviewsService {
  private readonly suspension: SuspensionService;

  constructor(
    private readonly prisma: PrismaService,
    @Optional() suspension?: SuspensionService,
  ) {
    // Optional so unit tests can construct the service with only
    // the Prisma mock; in the app the module always provides the
    // shared SuspensionService. The fallback uses the same Prisma
    // client, so the strike logic is still the single shared one.
    this.suspension = suspension ?? new SuspensionService(prisma);
  }

  // Create a review. Eligibility is enforced server-side, against
  // the actual status fields:
  //  - booking context: the booking must belong to this seeker and
  //    to this provider's service, and its contact must have been
  //    unlocked — contactUnlocked is set only by the 1-token accept
  //    transaction (and never cleared), so it is the durable record
  //    that the booking was accepted. A pending or declined booking
  //    is rejected with a 403.
  //  - job context: the job must belong to this seeker, and the
  //    provider's bid on it must be ACCEPTED — the status the award
  //    transaction sets on the picked bid. A pending, rejected or
  //    withdrawn bid (or no bid at all) is rejected with a 403.
  // One review per seeker per provider per context is enforced by
  // the two unique constraints on Review (see schema.prisma); a
  // duplicate surfaces as a 409, not a 500.
  async create(dto: CreateReviewDto): Promise<ReviewEntity> {
    if ((dto.bookingId ? 1 : 0) + (dto.jobId ? 1 : 0) !== 1) {
      throw new BadRequestException('Exactly one of bookingId and jobId is required.');
    }
    const provider = await this.prisma.provider.findUnique({ where: { id: dto.providerId } });
    if (!provider) {
      throw new NotFoundException(`Provider "${dto.providerId}" was not found.`);
    }
    const seeker = await this.prisma.user.findUnique({
      where: { id: dto.seekerId },
      include: { role: true },
    });
    if (!seeker) {
      throw new NotFoundException(`User "${dto.seekerId}" was not found.`);
    }
    // Strike suspension gate: an expired suspension is cleared
    // first, then a seeker still inside the suspension window is
    // refused with the suspension end time in the 403 body.
    const currentSeeker = await this.suspension.applyExpiryReset(seeker);
    this.suspension.assertNotSuspended(currentSeeker, seeker.role.role);
    if (dto.bookingId) {
      await this.checkBookingEligibility(dto);
    } else if (dto.jobId) {
      await this.checkJobEligibility(dto);
    }
    try {
      const row = await this.prisma.review.create({
        data: {
          providerId: dto.providerId,
          seekerId: dto.seekerId,
          bookingId: dto.bookingId ?? null,
          jobId: dto.jobId ?? null,
          statement: dto.statement,
          ratingStar: dto.ratingStar,
        },
        include: reviewInclude,
      });
      return toReviewEntity(row);
    } catch (error) {
      if (isUniqueConstraintError(error)) {
        throw new ConflictException(
          'A review already exists for this seeker, provider and booking/job.',
        );
      }
      throw error;
    }
  }

  // All reviews for one provider, newest first, with the average
  // star rating (rounded to one decimal; 0 when there are none)
  // and the total count.
  async findForProvider(providerId: string): Promise<{
    reviews: ReviewEntity[];
    averageRating: number;
    total: number;
  }> {
    const provider = await this.prisma.provider.findUnique({ where: { id: providerId } });
    if (!provider) {
      throw new NotFoundException(`Provider "${providerId}" was not found.`);
    }
    const rows = await this.prisma.review.findMany({
      where: { providerId },
      include: reviewInclude,
      orderBy: { createdAt: 'desc' },
    });
    const total = rows.length;
    const averageRating =
      total === 0
        ? 0
        : Math.round((rows.reduce((sum, row) => sum + row.ratingStar, 0) / total) * 10) / 10;
    return { reviews: rows.map(toReviewEntity), averageRating, total };
  }

  // Mark a review helpful. One vote per seeker: a repeat vote by the
  // same seeker returns the current review unchanged — never an
  // error, never a double count. A new vote creates the vote row
  // and increments helpfulCount in one transaction; the unique
  // (reviewId, seekerId) constraint is the backstop for a race.
  // A strike-suspended seeker may not cast a NEW vote (403, with
  // the suspension end time, after an expired suspension is
  // cleared). The gate runs after the repeat-vote no-op check:
  // a repeat vote writes nothing, so it stays a no-op even for a
  // suspended seeker.
  async helpful(id: string, dto: HelpfulVoteDto): Promise<ReviewEntity> {
    const existing = await this.prisma.review.findUnique({
      where: { id },
      include: reviewInclude,
    });
    if (!existing) {
      throw new NotFoundException(`Review "${id}" was not found.`);
    }
    const seeker = await this.prisma.user.findUnique({
      where: { id: dto.seekerId },
      include: { role: true },
    });
    if (!seeker) {
      throw new NotFoundException(`User "${dto.seekerId}" was not found.`);
    }
    const voteWhere = {
      reviewId_seekerId: { reviewId: id, seekerId: dto.seekerId },
    };
    const alreadyVoted = await this.prisma.reviewHelpfulVote.findUnique({ where: voteWhere });
    if (alreadyVoted) {
      return toReviewEntity(existing);
    }
    const currentSeeker = await this.suspension.applyExpiryReset(seeker);
    this.suspension.assertNotSuspended(currentSeeker, seeker.role.role);
    try {
      const updated = await this.prisma.$transaction(async (tx) => {
        await tx.reviewHelpfulVote.create({
          data: { reviewId: id, seekerId: dto.seekerId },
        });
        return tx.review.update({
          where: { id },
          data: { helpfulCount: { increment: 1 } },
          include: reviewInclude,
        });
      });
      return toReviewEntity(updated);
    } catch (error) {
      // A concurrent vote by the same seeker won the race: return
      // the current count instead of surfacing a 500.
      if (isUniqueConstraintError(error)) {
        const current = await this.prisma.review.findUnique({
          where: { id },
          include: reviewInclude,
        });
        if (current) return toReviewEntity(current);
      }
      throw error;
    }
  }

  private async checkBookingEligibility(dto: CreateReviewDto): Promise<void> {
    const booking = await this.prisma.booking.findUnique({
      where: { id: dto.bookingId as string },
      include: { service: { select: { providerId: true } } },
    });
    if (!booking) {
      throw new NotFoundException(`Booking "${dto.bookingId}" was not found.`);
    }
    if (booking.seekerId !== dto.seekerId) {
      throw new ForbiddenException('Only the seeker of this booking can review it.');
    }
    if (booking.service.providerId !== dto.providerId) {
      throw new ForbiddenException('This booking was not with this provider.');
    }
    if (!booking.contactUnlocked) {
      throw new ForbiddenException(
        'Reviews are only allowed after the booking is accepted.',
      );
    }
  }

  private async checkJobEligibility(dto: CreateReviewDto): Promise<void> {
    const job = await this.prisma.job.findUnique({ where: { id: dto.jobId as string } });
    if (!job) {
      throw new NotFoundException(`Job "${dto.jobId}" was not found.`);
    }
    if (job.seekerId !== dto.seekerId) {
      throw new ForbiddenException('Only the seeker of this job can review it.');
    }
    const awardedBid = await this.prisma.bid.findFirst({
      where: { jobId: dto.jobId as string, providerId: dto.providerId, status: 'ACCEPTED' },
    });
    // The status is checked again here, not only in the query: the
    // query filter is the fast path, this guard is the guarantee.
    if (!awardedBid || awardedBid.status !== 'ACCEPTED') {
      throw new ForbiddenException(
        'Reviews are only allowed after the provider\u2019s bid is awarded.',
      );
    }
  }
}

// True when the error is a Prisma unique-constraint violation
// (P2002), whether raised by the real client or surfaced as a
// plain { code } object.
function isUniqueConstraintError(error: unknown): boolean {
  if (error instanceof Prisma.PrismaClientKnownRequestError) {
    return error.code === 'P2002';
  }
  return (
    typeof error === 'object' &&
    error !== null &&
    'code' in error &&
    (error as { code?: unknown }).code === 'P2002'
  );
}
