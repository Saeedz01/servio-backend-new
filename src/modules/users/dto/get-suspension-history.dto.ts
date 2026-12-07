import { z } from 'zod';

// Query for GET /users/:id/suspension-history: the admin viewing
// the history. adminId is required and must name an admin-role
// user (403 otherwise — see users.service.ts). No pagination:
// history rows are few per user by construction (one per
// suspension lifecycle event).
export const getSuspensionHistorySchema = z.object({
  adminId: z.string().uuid('adminId must be a UUID.'),
});

export type GetSuspensionHistoryQuery = z.infer<typeof getSuspensionHistorySchema>;
