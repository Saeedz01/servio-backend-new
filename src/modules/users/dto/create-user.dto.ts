import { z } from 'zod';
import { serviceProfileAssignmentsSchema } from '../../provider-services/dto/service-profile-assignment.dto.js';

// What a client must send to register a user. The role is given by its
// name ("admin", "provider" or "seeker") and defaults to "seeker".
// profilePic is only used when the role is "provider": it is stored on
// the provider row that is created together with the user.
// serviceProfile is optional and only allowed for providers: when
// present, the provider's category assignments are created in the
// SAME transaction as the user, provider row and wallet, so a
// failed profile write leaves nothing behind. The assignments
// follow exactly the PUT service-profile validation (1–3
// categories, exactly one primary, existing categories and
// subcategories, admin limits). Without it, registration behaves
// exactly as before.
export const createUserSchema = z
  .object({
    name: z.string().trim().min(1, 'Name is required.'),
    phone: z.string().trim().min(7, 'Phone number looks too short.').max(20),
    password: z.string().min(6, 'Password must be at least 6 characters.'),
    role: z.enum(['admin', 'provider', 'seeker']).default('seeker'),
    profilePic: z.string().optional(),
    serviceProfile: z
      .object({ assignments: serviceProfileAssignmentsSchema })
      .optional(),
  })
  .refine(
    (data) => !data.serviceProfile || data.role === 'provider',
    'serviceProfile is only allowed when registering a provider.',
  );

export type CreateUserDto = z.infer<typeof createUserSchema>;
