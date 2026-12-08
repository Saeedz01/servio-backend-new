import { z } from 'zod';

// PATCH /provider-services/:id — category assignment fields only.
export const updateProviderServiceSchema = z
  .object({
    subcategoryIds: z
      .array(z.string().uuid('Each subcategory id must be a UUID.'))
      .min(1, 'At least one subcategory is required for each category.')
      .refine(
        (ids) => new Set(ids).size === ids.length,
        'subcategoryIds must not contain duplicates.',
      )
      .optional(),
    isPrimary: z.boolean().optional(),
    experience: z.coerce.number().min(0).max(60).optional(),
  })
  .refine(
    (data) =>
      data.subcategoryIds !== undefined ||
      data.isPrimary !== undefined ||
      data.experience !== undefined,
    'At least one of subcategoryIds, isPrimary and experience is required.',
  );

export type UpdateProviderServiceDto = z.infer<typeof updateProviderServiceSchema>;
