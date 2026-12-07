import type { Booking, BookingStatus, Service } from '@prisma/client';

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
    (row.contactExpiresAt === null || row.contactExpiresAt.getTime() > Date.now())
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
  // The provider's phone: the real number only once the booking is
  // unlocked, MASKED_PHONE while it is locked.
  providerPhone: string;
}

export interface BookingSeekerSummary {
  id: string;
  name: string;
  // The seeker's phone: the real number only once the booking is
  // unlocked, MASKED_PHONE while it is locked.
  phone: string;
}

export interface BookingEntity {
  id: string;
  seekerId: string;
  serviceId: string;
  address: string;
  lat: number;
  lng: number;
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
  createdAt: Date;
  updatedAt: Date;
  seeker?: BookingSeekerSummary;
  service?: BookingServiceSummary;
}

type BookingRow = Booking & {
  seeker?: { id: string; name: string; phone: string };
  service?: Pick<
    Service,
    'id' | 'providerId' | 'title' | 'description' | 'priceAmount' | 'visitCharges' | 'categoryId'
  > & {
    provider?: {
      id: string;
      userId: string;
      user: { id: string; name: string; phone: string };
    } | null;
  };
};

export function toBookingEntity(row: BookingRow): BookingEntity {
  // Phones follow EFFECTIVE visibility (unlock + unexpired);
  // the contactUnlocked field below keeps the stored value.
  const unlocked = isBookingContactVisible({
    contactUnlocked: row.contactUnlocked,
    contactExpiresAt: row.contactExpiresAt ?? null,
  });
  const entity: BookingEntity = {
    id: row.id,
    seekerId: row.seekerId,
    serviceId: row.serviceId,
    address: row.address,
    lat: row.lat,
    lng: row.lng,
    note: row.note,
    neededAt: row.neededAt,
    status: row.status,
    contactUnlocked: row.contactUnlocked,
    contactExpiresAt: row.contactExpiresAt ?? null,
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
      providerPhone: unlocked && providerPhone ? providerPhone : MASKED_PHONE,
    };
  }
  return entity;
}
