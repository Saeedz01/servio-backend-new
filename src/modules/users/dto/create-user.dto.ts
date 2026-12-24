import { z } from 'zod';
import { pkMobileSchema } from '../../../common/phone.js';
import {
  providerListingRequiredSchema,
  serviceProfileAssignmentsSchema,
} from '../../provider-services/dto/service-profile-assignment.dto.js';

// What a client must send to register a user. The role is given by its
// name ("admin", "provider" or "seeker") and defaults to "seeker".
// profilePic is only used when the role is "provider": it is stored on
// the provider row that is created together with the user.
// serviceProfile (category assignments) and providerListing (about,
// address, price range, …) are optional and only allowed for
// providers; when present they are created in the SAME transaction.
export const createUserSchema = z
  .object({
    name: z.string().trim().min(1, 'Name is required.').max(80, 'Name is too long.'),
    phone: pkMobileSchema,
    password: z.string().min(6, 'Password must be at least 6 characters.').max(128),
    role: z.enum(['admin', 'provider', 'seeker']).default('seeker'),
    profilePic: z.string().optional(),
    serviceProfile: z
      .object({ assignments: serviceProfileAssignmentsSchema })
      .optional(),
    providerListing: providerListingRequiredSchema.optional(),
  })
  .refine(
    (data) => !data.serviceProfile || data.role === 'provider',
    'serviceProfile is only allowed when registering a provider.',
  )
  .refine(
    (data) => !data.providerListing || data.role === 'provider',
    'providerListing is only allowed when registering a provider.',
  )
  .refine(
    (data) => !data.serviceProfile || !!data.providerListing,
    'providerListing is required when serviceProfile is provided.',
  );

export type CreateUserDto = z.infer<typeof createUserSchema>;
