import type { ServiceCity } from '@prisma/client';

// What the API returns for a city: the database row as-is.
export interface ServiceCityEntity {
  id: string;
  name: string;
  nameRoman: string;
  slug: string;
  isActive: boolean;
  createdAt: Date;
  updatedAt: Date;
}

// Converts a database row into the shape the API returns.
export function toServiceCityEntity(city: ServiceCity): ServiceCityEntity {
  return {
    id: city.id,
    name: city.name,
    nameRoman: city.nameRoman,
    slug: city.slug,
    isActive: city.isActive,
    createdAt: city.createdAt,
    updatedAt: city.updatedAt,
  };
}
