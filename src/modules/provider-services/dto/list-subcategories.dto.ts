import { z } from 'zod';

// Optional filter for GET /service-subcategories. When
// mainCategoryId is given it must be a UUID; when it is omitted
// every subcategory is returned. A mainCategoryId that names no
// category simply matches nothing (an empty list), like any
// other filtered list read.
export const listSubcategoriesSchema = z.object({
  mainCategoryId: z.string().uuid('mainCategoryId must be a UUID.').optional(),
});

export type ListSubcategoriesQuery = z.infer<typeof listSubcategoriesSchema>;
