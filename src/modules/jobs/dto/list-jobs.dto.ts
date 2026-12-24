import { z } from 'zod';

export const listJobsSchema = z.object({
  // Forced from the token for seekers (own jobs) and providers (relevant jobs).
  seekerId: z.string().uuid().optional(),
  categoryId: z.string().uuid().optional(),
  status: z.enum(['PENDING', 'AWARDED', 'CANCELLED', 'COMPLETED', 'EXPIRED']).optional(),
  providerId: z.string().uuid().optional(),
  q: z.string().trim().max(200, 'q must be at most 200 characters.').optional(),
  limit: z.coerce.number().int().min(1).max(200).default(100),
  offset: z.coerce.number().int().min(0).max(100_000).default(0),
});

export type ListJobsQuery = z.infer<typeof listJobsSchema>;
