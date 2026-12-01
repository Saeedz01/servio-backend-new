import { z } from 'zod';

// What a client must send to request a booking. Address and note
// have maximum lengths matching the request form, and neededAt
// must not be in the past: a booking for a time that already
// passed can never be fulfilled.
export const createBookingSchema = z.object({
  seekerId: z.string().uuid('seekerId must be a UUID.'),
  serviceId: z.string().uuid('serviceId must be a UUID.'),
  address: z
    .string()
    .trim()
    .min(1, 'Address is required.')
    .max(200, 'Address must be at most 200 characters.'),
  lat: z.number().optional(),
  lng: z.number().optional(),
  note: z.string().trim().max(500, 'Note must be at most 500 characters.').optional(),
  neededAt: z.coerce
    .date()
    .refine((date) => date.getTime() >= Date.now(), {
      message: 'neededAt must be in the future.',
    }),
});

export type CreateBookingDto = z.infer<typeof createBookingSchema>;
