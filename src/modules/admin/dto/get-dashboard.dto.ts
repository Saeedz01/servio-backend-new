import { z } from 'zod';

// Query for GET /admin/dashboard: the admin viewing the counts.
// adminId is required and must name an admin-role user (403
// otherwise — see admin.service.ts).
export const getDashboardSchema = z.object({
  adminId: z.string().uuid('adminId must be a UUID.'),
});

export type GetDashboardQuery = z.infer<typeof getDashboardSchema>;
