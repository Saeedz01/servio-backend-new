import type { Provider, Prisma, Role, User, UserStatus } from '@prisma/client';

export interface ProviderAvailability {
  days?: string[];
  hours?: string;
}

export interface WorkAreaEntity {
  id: string;
  name: string;
  lat: number;
  lng: number;
  radiusKm: number;
}

export interface ProviderListingEntity {
  about: string;
  photos: string[];
  address: string;
  lat: number;
  lng: number;
  locationName: string;
  visitCharges: number;
  travelRadiusKm: number;
  /** Other cities or towns the provider travels to for work. */
  workAreas: WorkAreaEntity[];
  priceMin: number;
  priceMax: number;
  availability: ProviderAvailability;
}

// The value a phone takes on the public user reads (GET /users
// and GET /users/:id): both numbers stay hidden until a token is
// spent on a booking/job unlock, so these reads NEVER carry real
// digits — the same sentinel the booking/job mappers use.
export const MASKED_PHONE = 'masked';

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
  // The provider's real coin (token wallet) balance, for the
  // admin users table. Null for non-providers and for a provider
  // with no wallet row yet — never a fabricated default.
  coinBalance: number | null;
  /** Present for providers — profile listing fields on `providers`. */
  providerListing: ProviderListingEntity | null;
  suspendedUntil: Date | null;
  isSuspended: boolean;
  approvedStrikes: number;
  createdAt: Date;
  updatedAt: Date;
}

type UserRow = User & {
  role: Role;
  provider: (Provider & { tokenWallet?: { balance: number } | null }) | null;
};

function asAvailability(value: Prisma.JsonValue): ProviderAvailability {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return {};
  const obj = value as Record<string, unknown>;
  const days = Array.isArray(obj.days)
    ? obj.days.filter((d): d is string => typeof d === 'string')
    : undefined;
  const hours = typeof obj.hours === 'string' ? obj.hours : undefined;
  return { ...(days ? { days } : {}), ...(hours ? { hours } : {}) };
}

function toProviderListing(provider: Provider & { workAreas?: WorkAreaEntity[] }): ProviderListingEntity {
  return {
    about: provider.about ?? '',
    photos: [...(provider.photos ?? [])],
    address: provider.address ?? '',
    lat: provider.lat ?? 0,
    lng: provider.lng ?? 0,
    locationName: provider.locationName ?? '',
    visitCharges: provider.visitCharges ?? 0,
    travelRadiusKm: provider.travelRadiusKm ?? 15,
    workAreas: (provider.workAreas ?? []).map((a) => ({ id: a.id, name: a.name, lat: a.lat, lng: a.lng, radiusKm: a.radiusKm })),
    priceMin: provider.priceMin ?? 0,
    priceMax: provider.priceMax ?? 0,
    availability: asAvailability(provider.availability as Prisma.JsonValue),
  };
}

export function toUserEntity(
  user: UserRow,
  approvedStrikes = 0,
  options?: { maskPhone?: boolean },
): UserEntity {
  const suspendedUntil = user.suspendedUntil ?? null;
  return {
    id: user.id,
    name: user.name,
    // Only the self responses (register/login/update) carry the
    // caller's own number; public reads pass maskPhone.
    phone: options?.maskPhone ? MASKED_PHONE : user.phone,
    role: user.role.role,
    status: user.status,
    profilePic: user.provider?.profilePic ?? null,
    providerId: user.provider?.id ?? null,
    coinBalance: user.provider?.tokenWallet?.balance ?? null,
    providerListing: user.provider ? toProviderListing(user.provider) : null,
    suspendedUntil,
    isSuspended:
      user.role.role === 'seeker' &&
      suspendedUntil !== null &&
      suspendedUntil.getTime() > Date.now(),
    approvedStrikes,
    createdAt: user.createdAt,
    updatedAt: user.updatedAt,
  };
}
