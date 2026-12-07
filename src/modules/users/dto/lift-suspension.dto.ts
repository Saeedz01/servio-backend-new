import { z } from 'zod';

// The body for POST /users/:id/lift-suspension: the admin lifting
// a strike suspension early. adminId is caller-supplied (there
// is no auth layer yet — see users.service.ts); the service
// checks that it names an admin-role user before lifting
// anything.
export const liftSuspensionSchema = z.object({
  adminId: z.string().uuid('adminId must be a UUID.'),
});

export type LiftSuspensionDto = z.infer<typeof liftSuspensionSchema>;
