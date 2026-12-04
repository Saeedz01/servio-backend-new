import { z } from 'zod';

// The body for PATCH /reports/:id/review: the admin deciding the
// report, and the decision. adminId is caller-supplied (there is
// no auth layer yet — see reports.service.ts); the service checks
// that it names an admin-role user before deciding anything.
export const reviewReportSchema = z.object({
  adminId: z.string().uuid('adminId must be a UUID.'),
  decision: z.enum(['APPROVED', 'REJECTED']),
});

export type ReviewReportDto = z.infer<typeof reviewReportSchema>;
