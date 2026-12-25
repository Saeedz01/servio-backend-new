import { Injectable } from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import { PrismaService } from '../../prisma/prisma.service.js';
import { isRealCoordinatePair } from '../../common/field-schemas.js';
import { MAX_TRAVEL_KM, boundingBox, haversineKm, roundKm } from './geo.js';

// Which providers a job reaches, and whether a provider reaches a job.
// A provider reaches a job when they offer its category, their account
// is active, and the job is within the travel radius of one of their
// bases: their home pin, or another work area they chose (a city they
// will travel to). Providers with no location yet reach every job in
// their categories (shown, never alerted), until they set one.

/** The widest travel radius anyone can choose (km). */
export { MAX_TRAVEL_KM };
/** Other work areas a provider may add besides home. */
export const MAX_WORK_AREAS = 3;
/** A little slack so a pin on the border does not flip in and out. */
const EDGE_KM = 1;

/** A place a provider works from: home (name null) or a work area. */
export interface Base {
  lat: number;
  lng: number;
  radiusKm: number;
  name: string | null;
}

export interface ProviderReach {
  providerId: string;
  userId: string;
  /** From the base that reaches the job (the nearest one). */
  distanceKm: number;
}

export interface Place {
  categoryId: string;
  latitude: number;
  longitude: number;
}

/** Home first, then the work areas; home only when it is a real pin. */
export function basesOf(
  home: { lat: number; lng: number; travelRadiusKm: number },
  areas: { name: string; lat: number; lng: number; radiusKm: number }[] = [],
): Base[] {
  const out: Base[] = [];
  if (isRealCoordinatePair(home.lat, home.lng)) out.push({ lat: home.lat, lng: home.lng, radiusKm: home.travelRadiusKm, name: null });
  for (const a of areas) out.push({ lat: a.lat, lng: a.lng, radiusKm: a.radiusKm, name: a.name });
  return out;
}

@Injectable()
export class MatchingService {
  constructor(private readonly prisma: PrismaService) {}

  /** Providers this job reaches (from home or a work area), nearest first. */
  async providersInReach(job: Place, excludeProviderIds: string[] = []): Promise<ProviderReach[]> {
    if (!isRealCoordinatePair(job.latitude, job.longitude)) return [];
    const box = boundingBox(job.latitude, job.longitude, MAX_TRAVEL_KM + EDGE_KM);
    const inBox = { lat: { gte: box.minLat, lte: box.maxLat }, lng: { gte: box.minLng, lte: box.maxLng } };
    const providerWhere: Prisma.ProviderWhereInput = {
      id: excludeProviderIds.length ? { notIn: excludeProviderIds } : undefined,
      user: { status: 'ACTIVE' },
      OR: [
        { providerServices: { some: { categoryId: job.categoryId } } },
        { services: { some: { categoryId: job.categoryId, status: 'ACTIVE' } } },
      ],
    };
    const [homes, areas] = await Promise.all([
      this.prisma.provider.findMany({
        where: { ...providerWhere, ...inBox },
        select: { id: true, userId: true, lat: true, lng: true, travelRadiusKm: true },
      }),
      this.prisma.providerArea.findMany({
        where: { ...inBox, provider: providerWhere },
        select: { providerId: true, lat: true, lng: true, radiusKm: true, provider: { select: { userId: true } } },
      }),
    ]);
    const best = new Map<string, ProviderReach>();
    const consider = (providerId: string, userId: string, lat: number, lng: number, radiusKm: number) => {
      if (!isRealCoordinatePair(lat, lng)) return;
      const d = haversineKm(job.latitude, job.longitude, lat, lng);
      if (d > radiusKm + EDGE_KM) return;
      const prev = best.get(providerId);
      if (!prev || d < prev.distanceKm) best.set(providerId, { providerId, userId, distanceKm: roundKm(d) });
    };
    for (const p of homes) consider(p.id, p.userId, p.lat, p.lng, p.travelRadiusKm);
    for (const a of areas) consider(a.providerId, a.provider.userId, a.lat, a.lng, a.radiusKm);
    return [...best.values()].sort((a, b) => a.distanceKm - b.distanceKm);
  }

  /** Every place the provider works from (empty when none is set yet). */
  async providerBases(providerId: string): Promise<Base[]> {
    const p = await this.prisma.provider.findUnique({
      where: { id: providerId },
      select: { lat: true, lng: true, travelRadiusKm: true, workAreas: { select: { name: true, lat: true, lng: true, radiusKm: true } } },
    });
    return p ? basesOf(p, p.workAreas) : [];
  }

  /** Whether any base reaches the job, the distance from the base that
   *  does (else the nearest), and that work area's name (null for home). */
  static reach(bases: Base[], job: { latitude: number; longitude: number }) {
    if (!bases.length || !isRealCoordinatePair(job.latitude, job.longitude)) {
      return { inReach: true, distanceKm: null as number | null, areaName: null as string | null };
    }
    const measured = bases.map((b) => ({ b, d: haversineKm(b.lat, b.lng, job.latitude, job.longitude) }));
    const covering = measured.filter((m) => m.d <= m.b.radiusKm + EDGE_KM).sort((x, y) => x.d - y.d);
    const pick = covering[0] ?? measured.sort((x, y) => x.d - y.d)[0];
    return { inReach: covering.length > 0, distanceKm: roundKm(pick.d) as number | null, areaName: pick.b.name };
  }
}
