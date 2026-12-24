import { z } from 'zod';
import { latitudeSchema, longitudeSchema } from '../../../common/field-schemas.js';

export const recommendProvidersSchema = z.object({
  categoryId: z.string().uuid(),
  lat: z.coerce.number().pipe(latitudeSchema),
  lng: z.coerce.number().pipe(longitudeSchema),
  radiusKm: z.coerce.number().min(1).max(100).default(25),
  limit: z.coerce.number().int().min(1).max(20).default(3),
});
export type RecommendProvidersQuery = z.infer<typeof recommendProvidersSchema>;
