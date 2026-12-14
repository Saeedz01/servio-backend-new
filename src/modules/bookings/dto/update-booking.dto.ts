import { z } from 'zod';
import {
  REAL_COORDINATES_MESSAGE,
  futureIsoDateTimeSchema,
  isValidOptionalCoordinatePair,
  latitudeSchema,
  locationNameSchema,
  longitudeSchema,
} from '../../../common/field-schemas.js';

// Partial booking update. A rescheduled neededAt follows the same
// rule as creation — a real calendar date-time, not in the past —
// so a PATCH cannot move a booking to an impossible or elapsed
// time the create path would have rejected. Coordinates may be
// omitted, but when sent they must be a complete real pair
// (never a half-pair or 0,0); locationName patches the readable
// name saved beside them.
export const updateBookingSchema = z
  .object({
    status: z
      .enum(['PENDING', 'ACCEPTED', 'DECLINED', 'CANCELLED', 'COMPLETED'])
      .optional(),
    address: z.string().optional(),
    note: z.string().optional(),
    lat: latitudeSchema.optional(),
    lng: longitudeSchema.optional(),
    locationName: locationNameSchema,
    neededAt: futureIsoDateTimeSchema('neededAt').optional(),
  })
  .superRefine((data, ctx) => {
    if (!isValidOptionalCoordinatePair(data.lat, data.lng)) {
      ctx.addIssue({
        code: 'custom',
        message: REAL_COORDINATES_MESSAGE,
        path: ['lat'],
      });
    }
  });

export type UpdateBookingDto = z.infer<typeof updateBookingSchema>;
