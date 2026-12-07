import type { ProviderService } from '@prisma/client';

// One subcategory, as nested inside a profile assignment: only
// the id and name the frontend needs to label a selected chip.
// A subcategory id stored on a profile row whose subcategory
// row no longer exists is omitted here (the id itself is still
// carried in subcategoryIds, so no stored data is hidden).
export interface ProviderServiceSubcategorySummary {
  id: string;
  name: string;
}

// What the API returns for one provider_services row: the row
// itself, plus the resolved subcategories. subcategoryIds is
// the stored array of ServiceSubcategory ids; subcategories
// resolves the ones that still exist to id + name.
export interface ProviderServiceEntity {
  id: string;
  providerId: string;
  categoryId: string;
  subcategoryIds: string[];
  subcategories: ProviderServiceSubcategorySummary[];
  isPrimary: boolean;
  createdAt: Date;
  updatedAt: Date;
}

type SubcategoryLookup = Map<string, ProviderServiceSubcategorySummary>;

// Converts a database row into the shape the API returns,
// resolving subcategory ids against the lookup built from the
// service_subcategories rows that still exist.
export function toProviderServiceEntity(
  row: ProviderService,
  subcategoriesById: SubcategoryLookup,
): ProviderServiceEntity {
  return {
    id: row.id,
    providerId: row.providerId,
    categoryId: row.categoryId,
    subcategoryIds: [...row.subcategoryIds],
    subcategories: row.subcategoryIds.flatMap((id) => {
      const found = subcategoriesById.get(id);
      return found ? [found] : [];
    }),
    isPrimary: row.isPrimary,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

// What GET /providers/:providerId/service-profile returns: the
// provider id plus every profile row, primary first, then in
// creation order.
export interface ServiceProfileEntity {
  providerId: string;
  assignments: ProviderServiceEntity[];
}
