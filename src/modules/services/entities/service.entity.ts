import { maskContacts } from '../../../common/contact-screening.js';
import type { Service, ServiceStatus, UserStatus } from '@prisma/client';

// The value the provider phone takes on every service read
// (list and detail): the number is revealed only through a
// booking/job unlock after a token is spent, never here — the
// same sentinel the booking/job mappers use.
export const MASKED_PHONE = 'masked';

// Optional provider identity joined on list/detail reads so seekers
// can map ACTIVE services to a karigar without a separate
// providers API. The phone is ALWAYS MASKED_PHONE here.
export interface ServiceProviderSummary {
  id: string;
  userId: string;
  name: string;
  phone: string;
  status: UserStatus;
  profilePic?: string | null;
  // The provider's saved profile location (providers.lat/lng);
  // (0, 0) means missing. The service row's own lat/lng above is
  // synced from this, but the summary carries it directly so
  // distance/map UI never has to guess which row it came from.
  lat: number;
  lng: number;
  locationName: string;
}

// One category assignment from the provider's provider_services
// profile rows: every category the provider registered (primary
// plus secondaries), with its subcategories. This is the shape
// GET /services exposes so discovery can count and offer
// secondary categories without a second request; the single
// bookable service row itself stays the primary category only.
export interface ServiceCategoryAssignment {
  categoryId: string;
  isPrimary: boolean;
  subcategoryIds: string[];
  // Display names for subcategoryIds (same order, unknown ids
  // dropped), so seeker chips/search never need a second request.
  subcategoryNames: string[];
}

// What the API returns for a service: the database row, with the
// availability JSON kept as-is. providerServiceId is the
// provider_services row the service is linked to, or null when
// it has none (services created before profiles existed).
export interface ServiceEntity {
  id: string;
  providerId: string;
  title: string;
  description: string;
  imageUrl: string;
  address: string;
  lat: number;
  lng: number;
  locationName: string;
  radiusKm: number;
  priceAmount: number;
  availability: unknown;
  status: ServiceStatus;
  categoryId: string;
  providerServiceId: string | null;
  specialty: string[];
  experience: number;
  visitCharges: number;
  createdAt: Date;
  updatedAt: Date;
  provider?: ServiceProviderSummary;
  // The provider's category assignments from provider_services
  // (primary + secondaries). Present only on list/detail reads,
  // which load the assignments; absent on create/update/remove,
  // which return the row alone.
  categories?: ServiceCategoryAssignment[];
}

type ServiceWithOptionalProvider = Service & {
  provider?: {
    id: string;
    userId: string;
    profilePic: string | null;
    lat?: number;
    lng?: number;
    locationName?: string;
    user: { id: string; name: string; phone: string; status: UserStatus };
  };
};

// Converts a database row into the shape the API returns. When
// the caller's assignments are supplied, they are attached as
// `categories`; otherwise the field is left absent.
export function toServiceEntity(
  service: ServiceWithOptionalProvider,
  categories?: ServiceCategoryAssignment[],
): ServiceEntity {
  const entity: ServiceEntity = {
    id: service.id,
    providerId: service.providerId,
    title: service.title,
    description: maskContacts(service.description),
    imageUrl: service.imageUrl,
    address: service.address,
    lat: service.lat,
    lng: service.lng,
    locationName: service.locationName ?? '',
    radiusKm: service.radiusKm,
    priceAmount: service.priceAmount,
    availability: service.availability,
    status: service.status,
    categoryId: service.categoryId,
    providerServiceId: service.providerServiceId ?? null,
    specialty: service.specialty,
    experience: service.experience,
    visitCharges: service.visitCharges,
    createdAt: service.createdAt,
    updatedAt: service.updatedAt,
  };
  if (service.provider?.user) {
    entity.provider = {
      id: service.provider.id,
      userId: service.provider.userId,
      name: service.provider.user.name,
      phone: MASKED_PHONE,
      status: service.provider.user.status,
      profilePic: service.provider.profilePic,
      lat: service.provider.lat ?? 0,
      lng: service.provider.lng ?? 0,
      locationName: service.provider.locationName ?? '',
    };
  }
  if (categories !== undefined) {
    entity.categories = categories;
  }
  return entity;
}
