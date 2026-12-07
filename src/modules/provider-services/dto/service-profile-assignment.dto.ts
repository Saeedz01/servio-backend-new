import { z } from 'zod';

// One category assignment inside a service profile: a main
// category, the subcategories offered under it, and whether it
// is the provider's primary category. Shared by the PUT
// service-profile body and the POST /users serviceProfile
// payload, so both validate identically. The service layer
// re-checks every rule here (existence, cross-category fit,
// limits) for direct callers; these schema rules are the
// HTTP-layer shape checks only.
export const serviceProfileAssignmentSchema = z.object({
  categoryId: z.string().uuid('categoryId must be a UUID.'),
  subcategoryIds: z
    .array(z.string().uuid('Each subcategory id must be a UUID.'))
    .min(1, 'At least one subcategory is required for each category.')
    .refine(
      (ids) => new Set(ids).size === ids.length,
      'subcategoryIds must not contain duplicates.',
    ),
  isPrimary: z.boolean(),
});

export type ServiceProfileAssignmentDto = z.infer<typeof serviceProfileAssignmentSchema>;

// A whole profile: 1–3 assignments, no category twice, exactly
// one primary. The limits on how many subcategories each row
// may hold are NOT checked here — they come from the current
// platform settings, which the service reads per write.
export const serviceProfileAssignmentsSchema = z
  .array(serviceProfileAssignmentSchema)
  .min(1, 'At least one category assignment is required.')
  .max(3, 'At most 3 category assignments are allowed.')
  .refine(
    (assignments) => new Set(assignments.map((a) => a.categoryId)).size === assignments.length,
    'Each category may appear only once in a service profile.',
  )
  .refine(
    (assignments) => assignments.filter((a) => a.isPrimary).length === 1,
    'Exactly one category assignment must be primary.',
  );
