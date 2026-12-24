import { z } from 'zod';

// List filters AND caller identity: seekerId / providerId both
// filter the list and identify the party asking, which is what
// unmasks unlocked phone numbers (see bookings.service.ts). A
// list with neither, or with an id that is not a party to a row,
// always returns masked phones for that row.
export const listBookingsSchema = z.object({
  seekerId: z.string().uuid().optional(),
  providerId: z.string().uuid().optional(),
  serviceId: z.string().uuid().optional(),
  // Set by the controller for admins only (never from the client).
  asAdmin: z.boolean().optional(),
  limit: z.coerce.number().int().min(1).max(200).default(100),
  offset: z.coerce.number().int().min(0).max(100_000).default(0),
  status: z
    .enum(['PENDING', 'ACCEPTED', 'DECLINED', 'CANCELLED', 'COMPLETED'])
    .optional(),
});

export type ListBookingsQuery = z.infer<typeof listBookingsSchema>;

// Optional caller identity for GET /bookings/:id: the same
// seekerId / providerId pair the list accepts. Unlocked phones
// are shown only when one of them matches a party to the booking.
export const getBookingSchema = z.object({
  seekerId: z.string().uuid().optional(),
  providerId: z.string().uuid().optional(),
});

export type GetBookingQuery = z.infer<typeof getBookingSchema>;
