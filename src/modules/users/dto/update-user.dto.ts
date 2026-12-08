import { z } from 'zod';
import { providerListingSchema } from '../../provider-services/dto/service-profile-assignment.dto.js';

// Partial update: every field is optional, only the fields that are
// sent are changed. The role cannot be changed here.
// providerListing patches the providers row (about, address, price
// range, map coords, …) and re-syncs the bookable services row.
export const updateUserSchema = z.object({
  name: z.string().trim().min(1, 'Name is required.').optional(),
  phone: z.string().trim().min(7, 'Phone number looks too short.').max(20).optional(),
  password: z.string().min(6, 'Password must be at least 6 characters.').optional(),
  status: z.enum(['ACTIVE', 'SUSPENDED']).optional(),
  profilePic: z.string().optional(),
  actorId: z.string().uuid('actorId must be a UUID.').optional(),
  providerListing: providerListingSchema.optional(),
});

export type UpdateUserDto = z.infer<typeof updateUserSchema>;
