import { z } from 'zod';

// Body for POST /conversations/:id/messages. Empty bodies are
// rejected: a message needs text.
export const createMessageSchema = z.object({
  senderId: z.string().uuid('senderId must be a UUID.'),
  body: z.string().trim().min(1, 'Message body is required.'),
});

export type CreateMessageDto = z.infer<typeof createMessageSchema>;
