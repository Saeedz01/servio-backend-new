import { z } from 'zod';

// Body for POST /conversations/:id/messages. Empty bodies are
// rejected: a message needs text.
export const createMessageSchema = z.object({
  senderId: z.string().uuid('senderId must be a UUID.'),
  body: z.string().trim().min(1, 'Message body is required.').max(2000, 'Message must be at most 2000 characters.'),
});

export type CreateMessageDto = z.infer<typeof createMessageSchema>;
