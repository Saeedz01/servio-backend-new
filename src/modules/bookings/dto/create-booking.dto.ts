import { z } from 'zod';
import {
  REAL_COORDINATES_MESSAGE,
  futureIsoDateTimeSchema,
  isRealCoordinatePair,
  latitudeSchema,
  locationNameSchema,
  longitudeSchema,
} from '../../../common/field-schemas.js';

// What a client must send to request a booking. Address and note
// have maximum lengths matching the request form, and neededAt
// must be a real calendar date-time in the future: a booking for
// a time that already passed can never be fulfilled, and an
// impossible date (31 November) is rejected, never rolled into
// the next month. lat/lng are REQUIRED and must be a real pair
// (in range, never 0,0): the provider travels to this location,
// so a missing/sentinel pair is a 400, not a stored row.
// locationName is the reverse-geocoded readable name for the
// pair (optional display text; coordinates stay primary).
// categoryId is optional: when sent, it names the category the
// seeker is requesting — one of the provider's provider_services
// assignments, primary or secondary — and the service layer
// rejects a category the provider has not registered. When
// omitted, the booking is against the service row's own
// (primary) category.
export const createBookingSchema = z
  .object({
    seekerId: z.string().uuid('seekerId must be a UUID.'),
    serviceId: z.string().uuid('serviceId must be a UUID.'),
    categoryId: z.string().uuid('categoryId must be a UUID.').optional(),
    address: z
      .string()
      .trim()
      .min(1, 'Address is required.')
      .max(200, 'Address must be at most 200 characters.'),
    lat: latitudeSchema,
    lng: longitudeSchema,
    locationName: locationNameSchema,
    note: z
      .string()
      .trim()
      .max(500, 'Note must be at most 500 characters.')
      .optional(),
    neededAt: futureIsoDateTimeSchema('neededAt'),
    // Seeker's budget: sets the coins the provider pays to accept.
    budgetMax: z.number().int().min(100).max(10_000_000).optional(),
  })
  .superRefine((data, ctx) => {
    if (!isRealCoordinatePair(data.lat, data.lng)) {
      ctx.addIssue({
        code: 'custom',
        message: REAL_COORDINATES_MESSAGE,
        path: ['lat'],
      });
    }
  });

export type CreateBookingDto = z.infer<typeof createBookingSchema>;
