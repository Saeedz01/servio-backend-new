import { z } from 'zod';

// Query for GET /platform-settings: the admin viewing the
// settings. adminId is required and must name an admin-role
// user (403 otherwise — see settings.service.ts).
export const getSettingsSchema = z.object({
  adminId: z.string().uuid('adminId must be a UUID.'),
});

export type GetSettingsQuery = z.infer<typeof getSettingsSchema>;
