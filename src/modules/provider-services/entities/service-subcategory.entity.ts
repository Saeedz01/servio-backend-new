import type { ServiceSubcategory } from '@prisma/client';

// What the API returns for a service subcategory: the database
// row as-is. Subcategories are seed-managed and read-only
// through the API, like the main categories.
export interface ServiceSubcategoryEntity {
  id: string;
  mainCategoryId: string;
  name: string;
  createdAt: Date;
  updatedAt: Date;
}

// Converts a database row into the shape the API returns.
export function toServiceSubcategoryEntity(row: ServiceSubcategory): ServiceSubcategoryEntity {
  return {
    id: row.id,
    mainCategoryId: row.mainCategoryId,
    name: row.name,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}
