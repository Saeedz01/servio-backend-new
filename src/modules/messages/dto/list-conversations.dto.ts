import { z } from 'zod';

// Query for GET /conversations: the viewer's user id. Conversations
// are returned where the user is the seeker or the provider's user.
export const listConversationsSchema = z.object({
  userId: z.string().uuid('userId must be a UUID.'),
});

export type ListConversationsQuery = z.infer<typeof listConversationsSchema>;
