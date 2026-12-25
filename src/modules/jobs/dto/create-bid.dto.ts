import { z } from 'zod';

export const createBidSchema = z.object({
  // Injected from the access token (see @Identity on the route).
  providerId: z.string().uuid('providerId must be a UUID.'),
  jobId: z.string().uuid('jobId must be a UUID.'),
  price: z
    .number()
    .int('Price must be whole rupees.')
    .min(100, 'Enter your price (at least PKR 100).')
    .max(10_000_000, 'Price is too large.'),
  note: z.string().trim().max(1000, 'Message must be at most 1000 characters.').optional(),
  visitFee: z.number().int().min(0, 'Visit fee cannot be negative.').max(100_000).optional(),
});

export type CreateBidDto = z.infer<typeof createBidSchema>;
