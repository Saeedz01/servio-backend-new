import type { Review } from '@prisma/client';

// What the API returns for a review: the database row, plus the
// seeker's name. Exactly one of bookingId / jobId is set.
export interface ReviewEntity {
  id: string;
  providerId: string;
  seekerId: string;
  seeker: { id: string; name: string };
  bookingId: string | null;
  jobId: string | null;
  statement: string;
  ratingStar: number;
  helpfulCount: number;
  createdAt: Date;
  updatedAt: Date;
}

type ReviewRow = Review & {
  seeker: { id: string; name: string };
};

// Converts a database row (with its seeker loaded) into the shape
// the API returns.
export function toReviewEntity(review: ReviewRow): ReviewEntity {
  return {
    id: review.id,
    providerId: review.providerId,
    seekerId: review.seekerId,
    seeker: review.seeker,
    bookingId: review.bookingId,
    jobId: review.jobId,
    statement: review.statement,
    ratingStar: review.ratingStar,
    helpfulCount: review.helpfulCount,
    createdAt: review.createdAt,
    updatedAt: review.updatedAt,
  };
}
