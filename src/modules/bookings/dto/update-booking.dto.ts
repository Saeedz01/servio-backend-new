import { z } from 'zod';
import {
  futureIsoDateTimeSchema,
  latitudeSchema,
  longitudeSchema,
} from '../../../common/field-schemas.js';

// Partial booking update. A rescheduled neededAt follows the same
// rule as creation — a real calendar date-time, not in the past —
// so a PATCH cannot move a booking to an impossible or elapsed
// time the create path would have rejected.
export const updateBookingSchema = z.object({
  status: z.enum(['PENDING', 'ACCEPTED', 'DECLINED', 'CANCELLED', 'COMPLETED']).optional(),
  address: z.string().optional(),
  note: z.string().optional(),
  lat: latitudeSchema.optional(),
  lng: longitudeSchema.optional(),
  neededAt: futureIsoDateTimeSchema('neededAt').optional(),
});

export type UpdateBookingDto = z.infer<typeof updateBookingSchema>;
