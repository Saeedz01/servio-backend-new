import { z } from 'zod';

// What a client must send to create a review. Exactly one context is
// required: a booking OR a job — never both, never neither.
export const createReviewSchema = z
  .object({
    providerId: z.string().uuid('providerId must be a UUID.'),
    seekerId: z.string().uuid('seekerId must be a UUID.'),
    bookingId: z.string().uuid('bookingId must be a UUID.').optional(),
    jobId: z.string().uuid('jobId must be a UUID.').optional(),
    statement: z.string().trim().min(1, 'Statement is required.'),
    ratingStar: z
      .number()
      .int('ratingStar must be an integer.')
      .min(1, 'ratingStar must be between 1 and 5.')
      .max(5, 'ratingStar must be between 1 and 5.'),
  })
  .refine((dto) => (dto.bookingId ? 1 : 0) + (dto.jobId ? 1 : 0) === 1, {
    message: 'Exactly one of bookingId and jobId is required.',
  });

export type CreateReviewDto = z.infer<typeof createReviewSchema>;
