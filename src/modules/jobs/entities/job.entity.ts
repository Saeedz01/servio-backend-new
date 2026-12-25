import { chargeableLeadFee } from '../../wallets/pricing.js';
import type { Job, JobSource, JobStatus, JobUrgency, TimeSlot } from '@prisma/client';

export const MASKED_PHONE = 'masked';

export interface JobEntity {
  id: string;
  seekerId: string;
  /** phone is the real number only for a provider whose contact the seeker unlocked. */
  seeker: { id: string; name: string; phone: string };
  categoryId: string;
  category: { id: string; slug: string; name: string };
  title: string;
  description: string;
  originalText: string;
  address: string;
  latitude: number;
  longitude: number;
  locationName: string;
  budgetMin: number | null;
  budgetMax: number | null;
  urgency: JobUrgency;
  preferredDate: Date | null;
  timeSlot: TimeSlot | null;
  source: JobSource;
  /** Coins a provider pays to bid on this job. */
  leadFeeCoins: number;
  expiresAt: Date | null;
  status: JobStatus;
  requestedAt: Date;
  createdAt: Date;
  updatedAt: Date;
  /** Number of live (pending or accepted) bids. */
  bidCount?: number;
  /** Bids still open before the cap is reached. */
  bidsLeft?: number;
  /** For the customer: open offers that came in since they last looked. */
  newOfferCount?: number;
  /** Provider views: km from the provider's saved location (or the work area that reaches it). */
  distanceKm?: number | null;
  /** Provider views: the work area (another city) that reaches this job; null when home does. */
  areaName?: string | null;
  /** For a provider viewer: their own bid on this job, if any. */
  myBid?: { id: string; status: string; price: number; contactUnlocked: boolean } | null;
}

type JobRow = Job & {
  seeker: { id: string; name: string; phone: string };
  category: { id: string; slug: string; name: string };
};

export interface JobViewExtras {
  showSeekerPhone?: boolean;
  /**
   * False for a provider who is not hired: no address, and the pin
   * rounded to about 1 km (the area, for distance), so the customer's
   * home is not shown to everyone who sees the job. Default true.
   */
  exactPlace?: boolean;
  newOfferCount?: number;
  distanceKm?: number | null;
  areaName?: string | null;
  bidCount?: number;
  maxBids?: number;
  myBid?: JobEntity['myBid'];
}

export function toJobEntity(job: JobRow, extras: JobViewExtras = {}): JobEntity {
  return {
    id: job.id,
    seekerId: job.seekerId,
    seeker: {
      id: job.seeker.id,
      name: job.seeker.name,
      phone: extras.showSeekerPhone ? job.seeker.phone : MASKED_PHONE,
    },
    categoryId: job.categoryId,
    category: job.category,
    title: job.title,
    description: job.description,
    originalText: job.originalText,
    address: extras.exactPlace === false ? '' : job.address,
    latitude: extras.exactPlace === false ? roughCoord(job.latitude) : job.latitude,
    longitude: extras.exactPlace === false ? roughCoord(job.longitude) : job.longitude,
    locationName: job.locationName ?? '',
    budgetMin: job.budgetMin,
    budgetMax: job.budgetMax,
    urgency: job.urgency,
    preferredDate: job.preferredDate,
    timeSlot: job.timeSlot,
    source: job.source,
    leadFeeCoins: chargeableLeadFee(job.leadFeeCoins),
    expiresAt: job.expiresAt,
    status: job.status,
    requestedAt: job.requestedAt,
    createdAt: job.createdAt,
    updatedAt: job.updatedAt,
    ...(extras.bidCount !== undefined
      ? {
          bidCount: extras.bidCount,
          ...(extras.maxBids !== undefined ? { bidsLeft: Math.max(0, extras.maxBids - extras.bidCount) } : {}),
        }
      : {}),
    ...(extras.myBid !== undefined ? { myBid: extras.myBid } : {}),
    ...(extras.newOfferCount !== undefined ? { newOfferCount: extras.newOfferCount } : {}),
    ...(extras.distanceKm !== undefined ? { distanceKm: extras.distanceKm } : {}),
    ...(extras.areaName ? { areaName: extras.areaName } : {}),
  };
}

/** Two decimals: about 1.1 km, enough for distance, not for a doorstep. */
function roughCoord(value: number): number {
  return Math.round(value * 100) / 100;
}
