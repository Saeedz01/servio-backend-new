import type { OfferMatch } from '../../matching/offer-match.js';
import type { Bid, BidStatus } from '@prisma/client';

/** One category assignment on the bidding provider (profile row). */
export interface BidProviderCategory {
  categoryId: string;
  categoryName: string;
  isPrimary: boolean;
  experience: number;
  subcategoryIds: string[];
  subcategoryNames: string[];
}

/** Provider summary on a bid — enough for the seeker bid-details card. */
export interface BidProviderSummary {
  id: string;
  userId: string;
  name: string;
  profilePic: string | null;
  about: string;
  priceMin: number;
  priceMax: number;
  /** Experience years from the primary category assignment (0 if none). */
  experience: number;
  locationName: string;
  // The provider's saved profile location (providers.lat/lng);
  // (0, 0) means missing — no distance/pin from it.
  lat: number;
  lng: number;
  categories: BidProviderCategory[];
}

// What the API returns for a bid: the database row, plus the provider
// who made it (listing + category profile for the seeker details view).
export interface BidEntity {
  id: string;
  providerId: string;
  provider: BidProviderSummary;
  jobId: string;
  price: number;
  note: string;
  visitFee: number;
  status: BidStatus;
  /** Coins held for this offer: taken only if the customer hires it, given back otherwise. */
  feeCoins: number;
  feeRefunded: boolean;
  /** True once the held coins were taken because this offer was hired. */
  feeCharged: boolean;
  /** True once the customer hired this offer (and the number is still in its visible window). */
  contactUnlocked: boolean;
  /** The provider's real phone, only for the seeker and only once hired. */
  providerPhone?: string;
  /** The chat about this offer, once the customer started one. */
  conversationId: string | null;
  /** For the customer: made after they last looked at the offers. */
  isNew?: boolean;
  /** For the customer: how well the provider fits the job (higher = better), with its parts. */
  match?: OfferMatch;
  createdAt: Date;
  updatedAt: Date;
}

type BidRow = Bid & {
  provider: {
    id: string;
    userId: string;
    profilePic: string | null;
    about: string;
    priceMin: number;
    priceMax: number;
    locationName?: string;
    lat?: number;
    lng?: number;
    user: { name: string; phone?: string };
    providerServices: {
      categoryId: string;
      isPrimary: boolean;
      experience: number;
      subcategoryIds: string[];
      category: { id: string; name: string };
    }[];
  };
};

// Numbers are shown only after hire: the hire is what the provider pays for.
export function isBidContactUnlocked(bid: { status: BidStatus }): boolean {
  return bid.status === 'ACCEPTED';
}

export interface BidViewOptions {
  showProviderPhone?: boolean;
  /** False once the pair's contact window (contactVisibilityDays) has ended. */
  contactActive?: boolean;
  conversationId?: string | null;
  isNew?: boolean;
  match?: OfferMatch;
}

// Converts a database row (with its provider listing + profile rows
// and resolved subcategory names) into the shape the API returns.

export function toBidEntity(
  bid: BidRow,
  subcategoryNamesById: Map<string, string> = new Map(),
  options: BidViewOptions = {},
): BidEntity {
  const contactUnlocked = isBidContactUnlocked(bid) && options.contactActive !== false;
  const categories: BidProviderCategory[] = [...bid.provider.providerServices]
    .sort((a, b) => Number(b.isPrimary) - Number(a.isPrimary))
    .map((row) => ({
      categoryId: row.categoryId,
      categoryName: row.category.name,
      isPrimary: row.isPrimary,
      experience: row.experience ?? 0,
      subcategoryIds: [...row.subcategoryIds],
      subcategoryNames: row.subcategoryIds.flatMap((id) => {
        const name = subcategoryNamesById.get(id);
        return name ? [name] : [];
      }),
    }));
  const primary = categories.find((c) => c.isPrimary) ?? categories[0];
  return {
    id: bid.id,
    providerId: bid.providerId,
    provider: {
      id: bid.provider.id,
      userId: bid.provider.userId,
      name: bid.provider.user.name,
      profilePic: bid.provider.profilePic,
      about: bid.provider.about ?? '',
      priceMin: bid.provider.priceMin ?? 0,
      priceMax: bid.provider.priceMax ?? 0,
      experience: primary?.experience ?? 0,
      locationName: bid.provider.locationName ?? '',
      lat: bid.provider.lat ?? 0,
      lng: bid.provider.lng ?? 0,
      categories,
    },
    jobId: bid.jobId,
    price: bid.price,
    note: bid.note,
    visitFee: bid.visitFee,
    status: bid.status,
    feeCoins: bid.feeCoins,
    feeRefunded: bid.feeRefundedAt !== null,
    feeCharged: bid.feeChargedAt !== null,
    contactUnlocked,
    ...(options.showProviderPhone && contactUnlocked && bid.provider.user.phone
      ? { providerPhone: bid.provider.user.phone }
      : {}),
    conversationId: options.conversationId ?? null,
    ...(options.isNew !== undefined ? { isNew: options.isNew } : {}),
    ...(options.match ? { match: options.match } : {}),
    createdAt: bid.createdAt,
    updatedAt: bid.updatedAt,
  };
}
