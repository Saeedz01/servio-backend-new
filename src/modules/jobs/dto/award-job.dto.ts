import { z } from 'zod';

export const awardJobSchema = z.object({
  // Injected from the access token.
  seekerId: z.string().uuid(),
  bidId: z.string().uuid('bidId must be a UUID.'),
});

export type AwardJobDto = z.infer<typeof awardJobSchema>;

/** Seeker-only job actions (cancel, complete, share contact): identity only. */
export const seekerActionSchema = z.object({
  seekerId: z.string().uuid(),
});
export type SeekerActionDto = z.infer<typeof seekerActionSchema>;
