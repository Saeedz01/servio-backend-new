import { z } from 'zod';

// Query for GET /reports: an optional status filter, and the admin
// viewing the list. adminId is required and must name an
// admin-role user (403 otherwise — see reports.service.ts).
export const listReportsSchema = z.object({
  status: z.enum(['PENDING', 'APPROVED', 'REJECTED']).optional(),
  adminId: z.string().uuid('adminId must be a UUID.'),
});

export type ListReportsQuery = z.infer<typeof listReportsSchema>;

// Query for GET /reports/:id: only the admin viewing the report.
export const reportAdminSchema = z.object({
  adminId: z.string().uuid('adminId must be a UUID.'),
});

export type ReportAdminQuery = z.infer<typeof reportAdminSchema>;
