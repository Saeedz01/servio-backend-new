import { z } from 'zod';

// The body for POST /jobs/:id/reveal: the provider spending 1 token
// to see the seeker's phone number.
export const revealJobSchema = z.object({
  providerId: z.string().uuid('providerId must be a UUID.'),
});

export type RevealJobDto = z.infer<typeof revealJobSchema>;
