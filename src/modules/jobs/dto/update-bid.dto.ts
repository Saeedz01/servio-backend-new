import { z } from 'zod';
import { createBidSchema } from './create-bid.dto.js';

export const updateBidSchema = createBidSchema
  .omit({ jobId: true })
  .partial()
  .required({ providerId: true });

export type UpdateBidDto = z.infer<typeof updateBidSchema>;

export const providerActionSchema = z.object({ providerId: z.string().uuid() });
export type ProviderActionDto = z.infer<typeof providerActionSchema>;
