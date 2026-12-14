import { z } from 'zod';
import { updateJobObjectSchema } from './create-job.dto.js';

// Partial update: every field is optional, only the fields that are
// sent are changed. The seeker who posted a job never changes, and
// the status is changed through the award/cancel/complete endpoints,
// not here. Coordinates follow the create rule when sent: a
// complete real pair, never a half-pair or (0, 0).
export const updateJobSchema = updateJobObjectSchema;

export type UpdateJobDto = z.infer<typeof updateJobSchema>;
