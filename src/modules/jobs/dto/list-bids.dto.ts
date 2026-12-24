import { z } from 'zod';

export const listBidsSchema = z.object({
  jobId: z.string().uuid().optional(),
  // A provider always sees only their own bids (forced from the token).
  providerId: z.string().uuid().optional(),
  status: z.enum(['PENDING', 'ACCEPTED', 'REJECTED', 'WITHDRAWN']).optional(),
  limit: z.coerce.number().int().min(1).max(200).default(100),
  offset: z.coerce.number().int().min(0).max(100_000).default(0),
});

export type ListBidsQuery = z.infer<typeof listBidsSchema>;
