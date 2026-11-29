import { z } from 'zod';

// Body for POST /conversations/:id/read: the reader's user id, used
// for the party check. Only the other party's messages are marked read.
export const markReadSchema = z.object({
  userId: z.string().uuid('userId must be a UUID.'),
});

export type MarkReadDto = z.infer<typeof markReadSchema>;
