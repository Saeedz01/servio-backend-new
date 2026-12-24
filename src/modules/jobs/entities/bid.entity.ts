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
  /** Coins the provider paid to place this bid. */
  feeCoins: number;
  feeRefunded: boolean;
  /** True once the seeker shared their number with this bidder, or awarded the bid. */
  contactUnlocked: boolean;
  /** The provider's real phone, only for the seeker and only once unlocked. */
  providerPhone?: string;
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

// Converts a database row (with its provider listing + profile rows
// and resolved subcategory names) into the shape the API returns.
export function isBidContactUnlocked(bid: { status: BidStatus; contactSharedAt: Date | null }): boolean {
  return bid.status === 'ACCEPTED' || bid.contactSharedAt !== null;
}

export function toBidEntity(
  bid: BidRow,
  subcategoryNamesById: Map<string, string> = new Map(),
  options: { showProviderPhone?: boolean } = {},
): BidEntity {
  const contactUnlocked = isBidContactUnlocked(bid);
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
    contactUnlocked,
    ...(options.showProviderPhone && contactUnlocked && bid.provider.user.phone
      ? { providerPhone: bid.provider.user.phone }
      : {}),
    createdAt: bid.createdAt,
    updatedAt: bid.updatedAt,
  };
}
