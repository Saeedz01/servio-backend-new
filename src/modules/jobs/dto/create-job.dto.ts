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
const budgetSchema = z
  .number()
  .int('Budget must be whole rupees.')
  .min(100, 'Budget must be at least PKR 100.')
  .max(10_000_000, 'Budget is too large.');

const createJobObjectSchema = z.object({
  // Injected from the access token (see @Identity on the route).
  seekerId: z.string().uuid('seekerId must be a UUID.'),
  categoryId: z.string().uuid('categoryId must be a UUID.'),
  title: plainText('Title is required.').pipe(z.string().max(120, 'Title must be at most 120 characters.')),
  description: z
    .string()
    .max(4000)
    .transform((value) => stripHtmlTags(value))
    .pipe(z.string().max(2000, 'Description must be at most 2000 characters.'))
    .optional(),
  // The seeker's own words, typed or transcribed from voice.
  originalText: z
    .string()
    .max(4000)
    .transform((value) => stripHtmlTags(value))
    .pipe(z.string().max(2000, 'Text must be at most 2000 characters.'))
    .optional(),
  address: z.string().trim().max(300, 'Address must be at most 300 characters.').optional(),
  budgetMin: budgetSchema.optional(),
  budgetMax: budgetSchema.optional(),
  urgency: z.enum(['NOW', 'TODAY', 'THIS_WEEK', 'FLEXIBLE']).optional(),
  preferredDate: isoDateTimeSchema('preferredDate').optional(),
  timeSlot: z.enum(['MORNING', 'AFTERNOON', 'EVENING']).optional(),
  source: z.enum(['TEXT', 'VOICE']).optional(),
  latitude: latitudeSchema,
  longitude: longitudeSchema,
  locationName: locationNameSchema,
  requestedAt: isoDateTimeSchema('requestedAt').optional(),
});

function checkBudget(data: { budgetMin?: number; budgetMax?: number }, ctx: z.RefinementCtx) {
  if (data.budgetMin !== undefined && data.budgetMax !== undefined && data.budgetMin > data.budgetMax) {
    ctx.addIssue({ code: 'custom', message: 'Minimum budget cannot be more than the maximum.', path: ['budgetMin'] });
  }
}

export const createJobSchema = createJobObjectSchema.superRefine(
  (data, ctx) => {
    checkBudget(data, ctx);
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
// Budget, category and source are fixed at posting: they set the bid
// fee providers already paid, so they cannot change afterwards.
export const updateJobObjectSchema = createJobObjectSchema
  .omit({ seekerId: true, categoryId: true, budgetMin: true, budgetMax: true, source: true })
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
