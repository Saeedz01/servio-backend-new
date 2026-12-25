import type { PrismaService } from '../../prisma/prisma.service.js';
import { isRealCoordinatePair } from '../../common/field-schemas.js';
import { haversineKm, roundKm } from './geo.js';
import { providerScore } from './provider-score.js';

// How well each offer's provider fits the job, for the customer's
// "Best match" order. Same score as everywhere else (provider-score),
// computed for many offers with three small queries.

export interface OfferMatch {
  score: number;
  distanceKm: number | null;
  rating: number | null;
  reviewCount: number;
}

interface OfferRow {
  id: string;
  providerId: string;
  job: { latitude: number; longitude: number; categoryId: string };
  provider: { lat: number; lng: number; createdAt: Date; providerServices: { categoryId: string; experience: number }[] };
}

export async function offerMatches(prisma: PrismaService, bids: OfferRow[], now = new Date()): Promise<Map<string, OfferMatch>> {
  const out = new Map<string, OfferMatch>();
  if (bids.length === 0) return out;
  const providerIds = [...new Set(bids.map((b) => b.providerId))];
  const [ratings, hires, areas] = await Promise.all([
    prisma.review.groupBy({ by: ['providerId'], where: { providerId: { in: providerIds } }, _avg: { ratingStar: true }, _count: { _all: true } }),
    prisma.bid.groupBy({ by: ['providerId'], where: { providerId: { in: providerIds }, status: 'ACCEPTED' }, _count: { _all: true } }),
    prisma.providerArea.findMany({ where: { providerId: { in: providerIds } }, select: { providerId: true, lat: true, lng: true, radiusKm: true } }),
  ]);
  const areasBy = new Map<string, typeof areas>();
  for (const a of areas) areasBy.set(a.providerId, [...(areasBy.get(a.providerId) ?? []), a]);
  const ratingBy = new Map(ratings.map((r) => [r.providerId, r]));
  const hiresBy = new Map(hires.map((h) => [h.providerId, h._count._all]));
  for (const bid of bids) {
    const { job, provider } = bid;
    const distanceKm =
      isRealCoordinatePair(job.latitude, job.longitude) && isRealCoordinatePair(provider.lat, provider.lng)
        ? roundKm(haversineKm(job.latitude, job.longitude, provider.lat, provider.lng))
        : null;
    // Shown: the honest distance from home. Ranked: from a work area the
    // provider chose that covers the job, when nearer (they agreed to go there).
    let scoreKm = distanceKm;
    if (isRealCoordinatePair(job.latitude, job.longitude)) {
      for (const a of areasBy.get(bid.providerId) ?? []) {
        const d = haversineKm(job.latitude, job.longitude, a.lat, a.lng);
        if (d <= a.radiusKm + 1 && (scoreKm === null || d < scoreKm)) scoreKm = roundKm(d);
      }
    }
    const r = ratingBy.get(bid.providerId);
    const rating = r?._avg.ratingStar ? Math.round(r._avg.ratingStar * 10) / 10 : null;
    const reviewCount = r?._count._all ?? 0;
    const experienceYears = provider.providerServices.find((s) => s.categoryId === job.categoryId)?.experience ?? 0;
    const score = providerScore({
      distanceKm: scoreKm,
      rating,
      reviewCount,
      experienceYears,
      completedJobs: hiresBy.get(bid.providerId) ?? 0,
      joinedAt: provider.createdAt,
      now,
    });
    out.set(bid.id, { score: Math.round(score * 100) / 100, distanceKm, rating, reviewCount });
  }
  return out;
}
