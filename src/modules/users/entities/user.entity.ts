import type { PriceUnit, Provider, Prisma, Role, User, UserStatus } from '@prisma/client';

export interface ProviderAvailability {
  days?: string[];
  hours?: string;
}

export interface ProviderListingEntity {
  about: string;
  photos: string[];
  address: string;
  lat: number;
  lng: number;
  serviceAreaId: string | null;
  visitCharges: number;
  priceMin: number;
  priceMax: number;
  priceUnit: PriceUnit;
  availability: ProviderAvailability;
}

// What the API returns for a user. The password hash is NEVER included.
// lastStrikeResetAt stays internal and is never exposed here.
export interface UserEntity {
  id: string;
  name: string;
  phone: string;
  role: string;
  status: UserStatus;
  profilePic: string | null;
  providerId: string | null;
  /** Present for providers — profile listing fields on `providers`. */
  providerListing: ProviderListingEntity | null;
  suspendedUntil: Date | null;
  isSuspended: boolean;
  approvedStrikes: number;
  createdAt: Date;
  updatedAt: Date;
}

type UserRow = User & { role: Role; provider: Provider | null };

function asAvailability(value: Prisma.JsonValue): ProviderAvailability {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return {};
  const obj = value as Record<string, unknown>;
  const days = Array.isArray(obj.days) ? obj.days.filter((d): d is string => typeof d === 'string') : undefined;
  const hours = typeof obj.hours === 'string' ? obj.hours : undefined;
  return { ...(days ? { days } : {}), ...(hours ? { hours } : {}) };
}

function toProviderListing(provider: Provider): ProviderListingEntity {
  return {
    about: provider.about ?? '',
    photos: [...(provider.photos ?? [])],
    address: provider.address ?? '',
    lat: provider.lat ?? 0,
    lng: provider.lng ?? 0,
    serviceAreaId: provider.serviceAreaId ?? null,
    visitCharges: provider.visitCharges ?? 0,
    priceMin: provider.priceMin ?? 0,
    priceMax: provider.priceMax ?? 0,
    priceUnit: provider.priceUnit ?? 'PER_VISIT',
    availability: asAvailability(provider.availability as Prisma.JsonValue),
  };
}

export function toUserEntity(user: UserRow, approvedStrikes = 0): UserEntity {
  const suspendedUntil = user.suspendedUntil ?? null;
  return {
    id: user.id,
    name: user.name,
    phone: user.phone,
    role: user.role.role,
    status: user.status,
    profilePic: user.provider?.profilePic ?? null,
    providerId: user.provider?.id ?? null,
    providerListing: user.provider ? toProviderListing(user.provider) : null,
    suspendedUntil,
    isSuspended:
      user.role.role === 'seeker' && suspendedUntil !== null && suspendedUntil.getTime() > Date.now(),
    approvedStrikes,
    createdAt: user.createdAt,
    updatedAt: user.updatedAt,
  };
}
