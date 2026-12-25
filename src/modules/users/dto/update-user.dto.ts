import { z } from 'zod';
import { pkMobileSchema } from '../../../common/phone.js';
import { providerListingSchema } from '../../provider-services/dto/service-profile-assignment.dto.js';

// Partial update: every field is optional, only the fields that are
// sent are changed. The role cannot be changed here.
// providerListing patches the providers row (about, address, price
// range, map coords, …) and re-syncs the bookable services row.
export const updateUserSchema = z.object({
  name: z.string().trim().min(1, 'Name is required.').max(80, 'Name is too long.').optional(),
  phone: pkMobileSchema.optional(),
  password: z.string().min(6, 'Password must be at least 6 characters.').max(128).optional(),
  status: z.enum(['ACTIVE', 'SUSPENDED']).optional(),
  profilePic: z.string().max(400_000).optional(),
  actorId: z.string().uuid('actorId must be a UUID.').optional(),
  providerListing: providerListingSchema.optional(),
});

export type UpdateUserDto = z.infer<typeof updateUserSchema>;
