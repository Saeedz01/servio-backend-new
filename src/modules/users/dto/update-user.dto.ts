import { z } from 'zod';

// Partial update: every field is optional, only the fields that are
// sent are changed. The role cannot be changed here.
//
// `actorId` is only required when `status` is sent (see
// users.service.ts): it names the user asking for the status change,
// so a status change is allowed only by the user themselves or by an
// admin. It is never stored. There is no authentication layer yet —
// `actorId` is caller-supplied, so this is id-based identity, not
// proof of who is calling (see the guard comment in users.service.ts).
export const updateUserSchema = z.object({
  name: z.string().trim().min(1, 'Name is required.').optional(),
  phone: z.string().trim().min(7, 'Phone number looks too short.').max(20).optional(),
  password: z.string().min(6, 'Password must be at least 6 characters.').optional(),
  status: z.enum(['ACTIVE', 'SUSPENDED']).optional(),
  profilePic: z.string().optional(),
  actorId: z.string().uuid('actorId must be a UUID.').optional(),
});

export type UpdateUserDto = z.infer<typeof updateUserSchema>;
