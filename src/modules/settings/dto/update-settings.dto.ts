import { z } from 'zod';

// A positive safe integer, with NO upper cap — an admin may set a
// large value if they want. Zero, negatives, decimals,
// non-numeric values and unsafe integers are rejected. Used for
// both the durations (whole days) and the subcategory limits
// (counts). Unknown keys are stripped by the validation pipe,
// as elsewhere in this codebase.
const positiveIntSchema = z
  .number()
  .int('Value must be a whole number.')
  .positive('Value must be a positive number.')
  .refine((value) => Number.isSafeInteger(value), 'Value must be a safe integer.');

// The body for PATCH /platform-settings: the admin changing the
// settings, and at least one of the four settings keys. Only the
// keys that are present are updated; an absent key is left
// untouched. A body with none of the four keys is a 400.
// adminId is caller-supplied (there is no auth layer yet — see
// settings.service.ts); the service checks that it names an
// admin-role user before changing anything.
export const updateSettingsSchema = z
  .object({
    adminId: z.string().uuid('adminId must be a UUID.'),
    suspensionDurationDays: positiveIntSchema.optional(),
    contactVisibilityDays: positiveIntSchema.optional(),
    maxPrimarySubcategories: positiveIntSchema.optional(),
    maxSecondarySubcategories: positiveIntSchema.optional(),
  })
  .refine(
    (data) =>
      data.suspensionDurationDays !== undefined ||
      data.contactVisibilityDays !== undefined ||
      data.maxPrimarySubcategories !== undefined ||
      data.maxSecondarySubcategories !== undefined,
    'At least one of suspensionDurationDays, contactVisibilityDays, maxPrimarySubcategories and maxSecondarySubcategories is required.',
  );

export type UpdateSettingsDto = z.infer<typeof updateSettingsSchema>;
