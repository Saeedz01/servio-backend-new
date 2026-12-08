import type { ProviderService } from '@prisma/client';

export interface ProviderServiceSubcategorySummary {
  id: string;
  name: string;
}

export interface ProviderServiceEntity {
  id: string;
  providerId: string;
  categoryId: string;
  subcategoryIds: string[];
  subcategories: ProviderServiceSubcategorySummary[];
  isPrimary: boolean;
  experience: number;
  createdAt: Date;
  updatedAt: Date;
}

type SubcategoryLookup = Map<string, ProviderServiceSubcategorySummary>;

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
    experience: row.experience ?? 0,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

export interface ServiceProfileEntity {
  providerId: string;
  assignments: ProviderServiceEntity[];
}
