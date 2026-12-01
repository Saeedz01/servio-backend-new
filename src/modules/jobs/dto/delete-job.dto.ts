import { z } from 'zod';

// Who is asking to delete a job, sent as the `seekerId` query
// parameter on DELETE /jobs/:id — the same id-based identity the
// other endpoints take (e.g. GET /jobs?seekerId=). There is no
// auth layer yet, so the caller-supplied id is the only identity
// available; the service compares it against the job's seekerId
// and rejects a mismatch with 403. The parameter is required: a
// missing seekerId is a 400, never a silent delete.
export const deleteJobSchema = z.object({
  seekerId: z.string().uuid('seekerId must be a UUID.'),
});

export type DeleteJobQuery = z.infer<typeof deleteJobSchema>;
