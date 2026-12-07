import { z } from 'zod';

// A duration in whole days: any positive safe integer is accepted,
// with NO upper cap — an admin may set a year if they want. Zero,
// negatives, decimals, non-numeric values and unsafe integers are
// rejected. Unknown keys are stripped by the validation pipe, as
// elsewhere in this codebase.
const durationSchema = z
  .number()
  .int('Duration must be a whole number of days.')
  .positive('Duration must be a positive number of days.')
  .refine((value) => Number.isSafeInteger(value), 'Duration must be a safe integer.');

// The body for PATCH /platform-settings: the admin changing the
// settings, and at least one of the two durations. Only the keys
// that are present are updated; an absent key is left untouched.
// A body with neither settings key is a 400. adminId is
// caller-supplied (there is no auth layer yet — see
// settings.service.ts); the service checks that it names an
// admin-role user before changing anything.
export const updateSettingsSchema = z
  .object({
    adminId: z.string().uuid('adminId must be a UUID.'),
    suspensionDurationDays: durationSchema.optional(),
    contactVisibilityDays: durationSchema.optional(),
  })
  .refine(
    (data) => data.suspensionDurationDays !== undefined || data.contactVisibilityDays !== undefined,
    'At least one of suspensionDurationDays and contactVisibilityDays is required.',
  );

export type UpdateSettingsDto = z.infer<typeof updateSettingsSchema>;
