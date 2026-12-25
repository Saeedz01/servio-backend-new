import { Injectable } from '@nestjs/common';
import { PrismaService } from '../../prisma/prisma.service.js';
import { isRealCoordinatePair } from '../../common/field-schemas.js';
import { MAX_TRAVEL_KM, boundingBox, haversineKm, roundKm } from './geo.js';

// Which providers a job reaches, and whether a provider reaches a job.
// A provider reaches a job when they offer its category, their account
// is active, and the job is within THEIR travel radius of their saved
// location. Providers with no location yet reach every job in their
// categories (shown, never alerted), until they set one.

/** The widest travel radius anyone can choose (km). */
export { MAX_TRAVEL_KM };
/** A little slack so a pin on the border does not flip in and out. */
const EDGE_KM = 1;

export interface ProviderReach {
  providerId: string;
  userId: string;
  distanceKm: number;
}

export interface Place {
  categoryId: string;
  latitude: number;
  longitude: number;
}

@Injectable()
export class MatchingService {
  constructor(private readonly prisma: PrismaService) {}

  /** Providers this job reaches, nearest first. */
  async providersInReach(job: Place, excludeProviderIds: string[] = []): Promise<ProviderReach[]> {
    if (!isRealCoordinatePair(job.latitude, job.longitude)) return [];
    const box = boundingBox(job.latitude, job.longitude, MAX_TRAVEL_KM + EDGE_KM);
    const rows = await this.prisma.provider.findMany({
      where: {
        id: excludeProviderIds.length ? { notIn: excludeProviderIds } : undefined,
        user: { status: 'ACTIVE' },
        lat: { gte: box.minLat, lte: box.maxLat },
        lng: { gte: box.minLng, lte: box.maxLng },
        OR: [
          { providerServices: { some: { categoryId: job.categoryId } } },
          { services: { some: { categoryId: job.categoryId, status: 'ACTIVE' } } },
        ],
      },
      select: { id: true, userId: true, lat: true, lng: true, travelRadiusKm: true },
    });
    return rows
      .map((p) => ({ p, d: haversineKm(job.latitude, job.longitude, p.lat, p.lng) }))
      .filter(({ p, d }) => isRealCoordinatePair(p.lat, p.lng) && d <= p.travelRadiusKm + EDGE_KM)
      .sort((a, b) => a.d - b.d)
      .map(({ p, d }) => ({ providerId: p.id, userId: p.userId, distanceKm: roundKm(d) }));
  }

  /** The provider's own location and radius, or null when not set yet. */
  async providerBase(providerId: string): Promise<{ lat: number; lng: number; radiusKm: number } | null> {
    const p = await this.prisma.provider.findUnique({ where: { id: providerId }, select: { lat: true, lng: true, travelRadiusKm: true } });
    return p && isRealCoordinatePair(p.lat, p.lng) ? { lat: p.lat, lng: p.lng, radiusKm: p.travelRadiusKm } : null;
  }

  /** Distance from the provider's base, and whether it is within their radius. */
  static reach(base: { lat: number; lng: number; radiusKm: number } | null, job: { latitude: number; longitude: number }) {
    if (!base || !isRealCoordinatePair(job.latitude, job.longitude)) return { inReach: true, distanceKm: null };
    const d = haversineKm(base.lat, base.lng, job.latitude, job.longitude);
    return { inReach: d <= base.radiusKm + EDGE_KM, distanceKm: roundKm(d) };
  }
}
