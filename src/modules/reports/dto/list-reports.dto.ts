import { z } from 'zod';

// Query for GET /reports: an optional status filter, plus exactly
// one identity — either the admin viewing the full list, or the
// reporter viewing only their own reports. A reporter must never
// see another reporter's reports (see reports.service.ts), and
// the detail/review endpoints stay admin-gated regardless.
export const listReportsSchema = z
  .object({
    status: z.enum(['PENDING', 'APPROVED', 'REJECTED']).optional(),
    adminId: z.string().uuid('adminId must be a UUID.').optional(),
    reporterId: z.string().uuid('reporterId must be a UUID.').optional(),
  })
  .refine((query) => Boolean(query.adminId) !== Boolean(query.reporterId), {
    message: 'Supply exactly one of adminId or reporterId.',
  });

export type ListReportsQuery = z.infer<typeof listReportsSchema>;

// Query for GET /reports/:id: only the admin viewing the report.
export const reportAdminSchema = z.object({
  adminId: z.string().uuid('adminId must be a UUID.'),
});

export type ReportAdminQuery = z.infer<typeof reportAdminSchema>;
