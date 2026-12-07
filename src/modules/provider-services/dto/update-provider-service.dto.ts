import { z } from 'zod';

// The body for PATCH /provider-services/:id: change the
// subcategories, promote the row to primary (which demotes the
// others), or both. At least one of the two keys must be
// present. Demoting the current primary with isPrimary: false
// is rejected by the service: a provider must always have
// exactly one primary category, and a demotion belongs to a
// promotion of another row (PUT, or PATCH on that row).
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
  })
  .refine(
    (data) => data.subcategoryIds !== undefined || data.isPrimary !== undefined,
    'At least one of subcategoryIds and isPrimary is required.',
  );

export type UpdateProviderServiceDto = z.infer<typeof updateProviderServiceSchema>;
