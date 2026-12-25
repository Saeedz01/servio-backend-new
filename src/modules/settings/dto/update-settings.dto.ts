import { z } from 'zod';
import { coinPacksSchema, leadFeeTiersSchema } from '../../wallets/pricing.js';

const positiveIntSchema = z
  .number()
  .int('Value must be a whole number.')
  .positive('Value must be a positive number.')
  .refine((value) => Number.isSafeInteger(value), 'Value must be a safe integer.');

const EDITABLE = [
  'suspensionDurationDays',
  'contactVisibilityDays',
  'maxPrimarySubcategories',
  'maxSecondarySubcategories',
  'welcomeCoins',
  'maxBidsPerJob',
  'jobExpiryDays',
  'leadFeeTiers',
  'coinPacks',
] as const;

export const updateSettingsSchema = z
  .object({
    // Injected from the access token (see @Identity on the route).
    adminId: z.string().uuid('adminId must be a UUID.'),
    suspensionDurationDays: positiveIntSchema.optional(),
    contactVisibilityDays: positiveIntSchema.optional(),
    maxPrimarySubcategories: positiveIntSchema.optional(),
    maxSecondarySubcategories: positiveIntSchema.optional(),
    welcomeCoins: z.number().int().min(0).max(10_000).optional(),
    maxBidsPerJob: z.number().int().min(1).max(50).optional(),
    jobExpiryDays: z.number().int().min(1).max(90).optional(),
    leadFeeTiers: leadFeeTiersSchema.optional(),
    coinPacks: coinPacksSchema.optional(),
  })
  .refine(
    (data) => EDITABLE.some((key) => data[key] !== undefined),
    `At least one of ${EDITABLE.join(', ')} is required.`,
  );

export type UpdateSettingsDto = z.infer<typeof updateSettingsSchema>;
