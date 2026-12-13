import { z } from 'zod';
import {
  futureIsoDateTimeSchema,
  latitudeSchema,
  longitudeSchema,
} from '../../../common/field-schemas.js';

// What a client must send to request a booking. Address and note
// have maximum lengths matching the request form, and neededAt
// must be a real calendar date-time in the future: a booking for
// a time that already passed can never be fulfilled, and an
// impossible date (31 November) is rejected, never rolled into
// the next month. lat/lng are optional (omitted stores 0,0 =
// missing) but range-checked when sent; address is required. categoryId is optional: when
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
  lat: latitudeSchema.optional(),
  lng: longitudeSchema.optional(),
  note: z.string().trim().max(500, 'Note must be at most 500 characters.').optional(),
  neededAt: futureIsoDateTimeSchema('neededAt'),
});

export type CreateBookingDto = z.infer<typeof createBookingSchema>;
