import { maskContacts } from '../../../common/contact-screening.js';
import type { Booking, BookingStatus, Service } from '@prisma/client';
import { CONTACT_UNLOCK_TOKEN_COST } from '../../../common/contact-unlock-cost.js';

// Tokens charged to the provider for accepting a booking (and
// unlocking both phone numbers). Charged once, atomically, inside
// the accept transaction — never with a read-then-update. The
// same value is exposed on every booking as unlockTokenCost, so
// clients can derive wallet history without a ledger: an
// accepted booking cost exactly this, once.
export const BOOKING_UNLOCK_TOKEN_COST = CONTACT_UNLOCK_TOKEN_COST;

// The value phone numbers take while a booking is still locked.
// The mapper below never returns real digits until the contact is
// effectively unlocked, so the gate is server-side, not UI-only.
export const MASKED_PHONE = 'masked';

// Whether the phones on a booking row may be shown: the durable
// contactUnlocked flag AND an expiry that has not passed. A NULL
// contactExpiresAt means the unlock predates expiry
// (grandfathered): visibility never ends. Expiry bounds phone
// visibility ONLY — contactUnlocked stays true as the durable
// record for the messages gate and review eligibility.
export function isBookingContactVisible(row: {
  contactUnlocked: boolean;
  contactExpiresAt: Date | null;
}): boolean {
  return (
    row.contactUnlocked &&
    (row.contactExpiresAt === null ||
      row.contactExpiresAt.getTime() > Date.now())
  );
}

export interface BookingServiceSummary {
  id: string;
  providerId: string;
  title: string;
  description: string;
  priceAmount: number;
  visitCharges: number;
  categoryId: string;
  // The bookable service row's coordinates (synced from the
  // provider's saved profile location), and the provider's saved
  // location itself (providers.lat/lng). Together with the
  // booking's own lat/lng (where the work is needed) these are
  // everything the provider UI needs for distance + map. The
  // pair (0, 0) means MISSING — never compute a distance or
  // place a pin from it.
  lat: number;
  lng: number;
  locationName: string;
  providerLat: number;
  providerLng: number;
  providerLocationName: string;
  // The provider's phone: the real number only once the booking is
  // unlocked AND the caller is a party to it, MASKED_PHONE
  // otherwise (locked, expired, or a non-party/no identity).
  providerPhone: string;
}

export interface BookingSeekerSummary {
  id: string;
  name: string;
  // The seeker's phone: the real number only once the booking is
  // unlocked AND the caller is a party to it, MASKED_PHONE
  // otherwise (locked, expired, or a non-party/no identity).
  phone: string;
}

export interface BookingEntity {
  id: string;
  seekerId: string;
  serviceId: string;
  // The category the seeker requested (one of the provider's
  // assignments), or null when no category was named.
  categoryId: string | null;
  address: string;
  lat: number;
  lng: number;
  locationName: string;
  note: string;
  neededAt: Date;
  status: BookingStatus;
  // The stored unlock flag: true once the provider accepted. It
  // is returned AS STORED and is never rewritten when phone
  // visibility expires — it is the durable record for the
  // messages gate and review eligibility.
  contactUnlocked: boolean;
  // When phone visibility from the unlock ends (null =
  // grandfathered, visible forever). Clients compare it with
  // the current time to know whether the phones below are real.
  contactExpiresAt: Date | null;
  // Tokens the accept charged for this booking: 1 once the
  // booking is accepted (contactUnlocked), 0 while it is
  // pending or declined. Together with status and createdAt,
  // this is everything a client needs to derive the -1 wallet
  // history entry for an acceptance — there is no ledger table.
  unlockTokenCost: number;
  // Coins the provider pays (or paid) to accept this request.
  leadFeeCoins: number;
  budgetMax: number | null;
  createdAt: Date;
  updatedAt: Date;
  seeker?: BookingSeekerSummary;
  service?: BookingServiceSummary;
}

type BookingRow = Booking & {
  seeker?: { id: string; name: string; phone: string };
  service?: Pick<
    Service,
    | 'id'
    | 'providerId'
    | 'title'
    | 'description'
    | 'priceAmount'
    | 'visitCharges'
    | 'categoryId'
    | 'lat'
    | 'lng'
    | 'locationName'
  > & {
    provider?: {
      id: string;
      userId: string;
      lat?: number;
      lng?: number;
      locationName?: string;
      user: { id: string; name: string; phone: string };
    } | null;
  };
};

// Caller identity for the phone gate: the seekerId / providerId
// the caller claims (there is no auth layer yet — real auth
// replaces this later). Unlocked numbers are shown ONLY to a
// party: the booking's seeker, or the provider who owns the
// booked service. No identity, or an identity that is not a
// party, always gets MASKED_PHONE — even on an unlocked booking.
export interface BookingViewer {
  seekerId?: string;
  providerId?: string;
}

export function toBookingEntity(
  row: BookingRow,
  viewer?: BookingViewer,
): BookingEntity {
  // Phones follow EFFECTIVE visibility (unlock + unexpired) AND
  // party identity; the contactUnlocked field below keeps the
  // stored value.
  const isParty =
    (viewer?.seekerId !== undefined && viewer.seekerId === row.seekerId) ||
    (viewer?.providerId !== undefined &&
      row.service !== undefined &&
      viewer.providerId === row.service.providerId);
  const unlocked =
    isParty &&
    isBookingContactVisible({
      contactUnlocked: row.contactUnlocked,
      contactExpiresAt: row.contactExpiresAt ?? null,
    });
  const isSeeker = viewer?.seekerId !== undefined && viewer.seekerId === row.seekerId;
  // Only a provider viewer is limited; admins and the customer see it all.
  const placeHidden = !isSeeker && viewer?.providerId !== undefined && !unlocked;
  const entity: BookingEntity = {
    id: row.id,
    seekerId: row.seekerId,
    serviceId: row.serviceId,
    categoryId: row.categoryId ?? null,
    // The provider sees the customer's address and exact pin only once
    // they accepted (and the contact window is open); before that, the
    // area and a pin rounded to about 1 km. The customer always sees theirs.
    address: placeHidden ? '' : row.address,
    lat: placeHidden ? Math.round(row.lat * 100) / 100 : row.lat,
    lng: placeHidden ? Math.round(row.lng * 100) / 100 : row.lng,
    locationName: row.locationName ?? '',
    note: maskContacts(row.note),
    neededAt: row.neededAt,
    status: row.status,
    contactUnlocked: row.contactUnlocked,
    contactExpiresAt: row.contactExpiresAt ?? null,
    unlockTokenCost: row.contactUnlocked ? row.leadFeeCoins : 0,
    leadFeeCoins: row.leadFeeCoins,
    budgetMax: row.budgetMax,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
  if (row.seeker) {
    entity.seeker = {
      id: row.seeker.id,
      name: row.seeker.name,
      phone: unlocked ? row.seeker.phone : MASKED_PHONE,
    };
  }
  if (row.service) {
    const providerPhone = row.service.provider?.user.phone;
    entity.service = {
      id: row.service.id,
      providerId: row.service.providerId,
      title: row.service.title,
      description: row.service.description,
      priceAmount: row.service.priceAmount,
      visitCharges: row.service.visitCharges,
      categoryId: row.service.categoryId,
      lat: row.service.lat ?? 0,
      lng: row.service.lng ?? 0,
      locationName: row.service.locationName ?? '',
      providerLat: row.service.provider?.lat ?? 0,
      providerLng: row.service.provider?.lng ?? 0,
      providerLocationName: row.service.provider?.locationName ?? '',
      providerPhone: unlocked && providerPhone ? providerPhone : MASKED_PHONE,
    };
  }
  return entity;
}
