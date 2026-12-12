import { z } from 'zod';

// What a client must send to request a booking. Address and note
// have maximum lengths matching the request form, and neededAt
// must not be in the past: a booking for a time that already
// passed can never be fulfilled. categoryId is optional: when
// sent, it names the category the seeker is requesting — one of
// the provider's provider_services assignments, primary or
// secondary — and the service layer rejects a category the
// provider has not registered. When omitted, the booking is
// against the service row's own (primary) category.
export const createBookingSchema = z.object({
  seekerId: z.string().uuid('seekerId must be a UUID.'),
  serviceId: z.string().uuid('serviceId must be a UUID.'),
  categoryId: z.string().uuid('categoryId must be a UUID.').optional(),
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
