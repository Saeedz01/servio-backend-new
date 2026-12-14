import { z } from 'zod';
import {
  REAL_COORDINATES_MESSAGE,
  isRealCoordinatePair,
  isValidOptionalCoordinatePair,
  isoDateTimeSchema,
  latitudeSchema,
  locationNameSchema,
  longitudeSchema,
} from '../../../common/field-schemas.js';

// Strip HTML tags from user-entered plain text: job titles and
// descriptions are stored and rendered as plain text only, so a
// pasted "<b>bold</b>" is stored as "bold". Only `<...>` runs are
// removed; the text between tags is kept, and the result is
// trimmed. Nothing here renders HTML, ever.
export function stripHtmlTags(value: string): string {
  return value.replace(/<[^>]*>/g, '').trim();
}

// A required plain-text field: tags stripped, then the result
// must still be non-empty, so a title made only of tags is
// rejected instead of stored blank.
const plainText = (message: string) =>
  z
    .string()
    .transform((value) => stripHtmlTags(value))
    .pipe(z.string().min(1, message));

// What a client must send to post a job. The seeker, category,
// title and a REAL latitude/longitude pair are required (in
// range, never 0,0 — providers travel to this location and
// nearest-first ordering starts from it); everything else falls
// back to the defaults in the service layer (see
// jobs.service.ts). locationName is the reverse-geocoded
// readable name for the pair (optional display text).
// requestedAt is when the seeker wants the work done; when it is not
// sent, the job is requested for right now. It must be a real
// calendar date-time when sent (an impossible date is rejected,
// never rolled forward), but it is NOT required to be in the
// future: "right now" is a legitimate value and is already a few
// milliseconds past by the time the server validates it.
const createJobObjectSchema = z.object({
  seekerId: z.string().uuid('seekerId must be a UUID.'),
  categoryId: z.string().uuid('categoryId must be a UUID.'),
  title: plainText('Title is required.'),
  description: z
    .string()
    .transform((value) => stripHtmlTags(value))
    .optional(),
  address: z.string().optional(),
  latitude: latitudeSchema,
  longitude: longitudeSchema,
  locationName: locationNameSchema,
  requestedAt: isoDateTimeSchema('requestedAt').optional(),
});

export const createJobSchema = createJobObjectSchema.superRefine(
  (data, ctx) => {
    if (!isRealCoordinatePair(data.latitude, data.longitude)) {
      ctx.addIssue({
        code: 'custom',
        message: REAL_COORDINATES_MESSAGE,
        path: ['latitude'],
      });
    }
  },
);

// Partial-update shape (see update-job.dto.ts): every field
// optional, but a coordinate pair, when sent, must be complete
// and real — never a half-pair or (0, 0).
export const updateJobObjectSchema = createJobObjectSchema
  .omit({ seekerId: true })
  .partial()
  .superRefine((data, ctx) => {
    if (!isValidOptionalCoordinatePair(data.latitude, data.longitude)) {
      ctx.addIssue({
        code: 'custom',
        message: REAL_COORDINATES_MESSAGE,
        path: ['latitude'],
      });
    }
  });

export type CreateJobDto = z.infer<typeof createJobSchema>;
