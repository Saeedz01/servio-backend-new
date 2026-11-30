import { z } from 'zod';

// The body for POST /reviews/:id/helpful: the seeker marking the
// review helpful. A repeat vote by the same seeker is a no-op, not
// an error, so the seeker id is all the endpoint needs.
export const helpfulVoteSchema = z.object({
  seekerId: z.string().uuid('seekerId must be a UUID.'),
});

export type HelpfulVoteDto = z.infer<typeof helpfulVoteSchema>;
