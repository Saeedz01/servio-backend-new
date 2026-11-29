import { z } from 'zod';

// Query for GET /conversations/:id/messages: the caller's user id,
// used for the party check.
export const listMessagesSchema = z.object({
  userId: z.string().uuid('userId must be a UUID.'),
});

export type ListMessagesQuery = z.infer<typeof listMessagesSchema>;
