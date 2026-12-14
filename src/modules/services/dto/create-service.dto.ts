import { z } from 'zod';
import {
  latitudeSchema,
  locationNameSchema,
  longitudeSchema,
} from '../../../common/field-schemas.js';

// What a client must send to create a service. Only providerId and
// categoryId are required; everything else falls back to the
// defaults in the service layer (see services.service.ts). title
// is optional: when it is absent or empty, the service derives it
// from the category's name. radiusKm and specialty are optional
// with their existing defaults (10 / []). providerServiceId is
// optional: when given, the linked profile row must belong to the
// same provider and category as the service being created.
// Unknown fields (the removed serviceAreaId / priceUnit included)
// are stripped by Zod, never stored.
export const createServiceSchema = z.object({
  providerId: z.string().uuid('providerId must be a UUID.'),
  title: z.string().optional(),
  description: z.string().optional(),
  imageUrl: z.string().optional(),
  address: z.string().optional(),
  lat: latitudeSchema.optional(),
  lng: longitudeSchema.optional(),
  locationName: locationNameSchema,
  radiusKm: z.number().positive().optional(),
  priceAmount: z.number().min(0).optional(),
  availability: z.record(z.string(), z.unknown()).optional(),
  status: z.enum(['DRAFT', 'ACTIVE', 'INACTIVE']).optional(),
  categoryId: z.string().uuid('categoryId must be a UUID.'),
  providerServiceId: z
    .string()
    .uuid('providerServiceId must be a UUID.')
    .optional(),
  specialty: z.array(z.string()).optional(),
  experience: z.number().min(0).optional(),
  visitCharges: z.number().min(0).optional(),
});

export type CreateServiceDto = z.infer<typeof createServiceSchema>;
