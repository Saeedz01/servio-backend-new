import { describe, expect, it, vi } from 'vitest';
import { MatchingService } from './matching.service.js';
import { JobAlertsService, MAX_WAVES, WAVE_SIZE } from './job-alerts.service.js';
import { providerScore } from './provider-score.js';
import { haversineKm } from './geo.js';

const job = { id: 'job-1', categoryId: 'cat-1', latitude: 31.52, longitude: 74.35 };

function provider(id: string, kmNorth: number, radius = 10) {
  return { id, userId: `u-${id}`, lat: 31.52 + kmNorth / 111, lng: 74.35, travelRadiusKm: radius };
}

describe('MatchingService.providersInReach', () => {
  it('keeps providers whose OWN radius covers the job, nearest first', async () => {
    const prisma = {
      provider: {
        findMany: vi.fn().mockResolvedValue([provider('far', 20, 10), provider('wide', 20, 30), provider('near', 2), provider('here', 0)]),
      },
      providerArea: { findMany: vi.fn().mockResolvedValue([]) },
    };
    const rows = await new MatchingService(prisma as never).providersInReach(job);
    expect(rows.map((r) => r.providerId)).toEqual(['here', 'near', 'wide']);
    expect(rows[1].distanceKm).toBe(2);
  });

  it('never matches a job without a real pin', async () => {
    const prisma = { provider: { findMany: vi.fn() } };
    expect(await new MatchingService(prisma as never).providersInReach({ ...job, latitude: 0, longitude: 0 })).toEqual([]);
    expect(prisma.provider.findMany).not.toHaveBeenCalled();
  });

  it('reaches a provider from another city they chose to work in', async () => {
    // Home 120 km away (Okara); a Lahore work area of 15 km covers the job.
    const prisma = {
      provider: { findMany: vi.fn().mockResolvedValue([]) },
      providerArea: {
        findMany: vi.fn().mockResolvedValue([
          { providerId: 'okara', lat: 31.52 + 4 / 111, lng: 74.35, radiusKm: 15, provider: { userId: 'u-okara' } },
          { providerId: 'small', lat: 31.52 + 9 / 111, lng: 74.35, radiusKm: 5, provider: { userId: 'u-small' } },
        ]),
      },
    };
    const rows = await new MatchingService(prisma as never).providersInReach(job);
    expect(rows).toEqual([{ providerId: 'okara', userId: 'u-okara', distanceKm: 4 }]);
  });

  it('reach(): no saved location means every job is in reach', () => {
    expect(MatchingService.reach([], job)).toEqual({ inReach: true, distanceKm: null, areaName: null });
    expect(MatchingService.reach([{ lat: 31.52, lng: 74.35, radiusKm: 5, name: null }], { latitude: 31.7, longitude: 74.35 }).inReach).toBe(false);
  });

  it('reach(): a work area that covers the job wins, with its name', () => {
    const home = { lat: 30.81, lng: 73.45, radiusKm: 20, name: null };
    const lahore = { lat: 31.52, lng: 74.35, radiusKm: 15, name: 'Lahore' };
    const r = MatchingService.reach([home, lahore], { latitude: 31.55, longitude: 74.35 });
    expect(r).toMatchObject({ inReach: true, areaName: 'Lahore' });
    expect(r.distanceKm).toBeLessThan(5);
  });
});

describe('providerScore', () => {
  it('prefers nearer providers, and ratings only with reviews behind them', () => {
    const base = { rating: 4.5, reviewCount: 10, experienceYears: 3 };
    expect(providerScore({ ...base, distanceKm: 2 })).toBeGreaterThan(providerScore({ ...base, distanceKm: 8 }));
    const fewReviews = providerScore({ distanceKm: 3, rating: 5, reviewCount: 1, experienceYears: 3 });
    const manyReviews = providerScore({ distanceKm: 3, rating: 4.8, reviewCount: 20, experienceYears: 3 });
    expect(manyReviews).toBeGreaterThan(fewReviews);
  });

  it('gives a new provider with few jobs a boost, which ends after 30 days or 3 jobs', () => {
    const now = new Date('2026-12-25T00:00:00Z');
    const p = { distanceKm: 4, rating: null, reviewCount: 0, experienceYears: 2, now };
    const fresh = providerScore({ ...p, joinedAt: new Date('2026-12-20T00:00:00Z') });
    const old = providerScore({ ...p, joinedAt: new Date('2026-10-01T00:00:00Z') });
    const busy = providerScore({ ...p, joinedAt: new Date('2026-12-20T00:00:00Z'), completedJobs: 3 });
    expect(fresh).toBeGreaterThan(old);
    expect(busy).toBeLessThan(fresh + 0.2);
  });
});

describe('JobAlertsService', () => {
  function setup(reachCount: number, offers = 0) {
    const reach = Array.from({ length: reachCount }, (_, i) => ({ providerId: `p${i}`, userId: `u${i}`, distanceKm: i + 1 }));
    const prisma = {
      job: {
        findUnique: vi.fn().mockResolvedValue({
          id: 'job-1',
          title: 'Nalka leak',
          urgency: 'NOW',
          categoryId: 'cat-1',
          latitude: 31.52,
          longitude: 74.35,
          locationName: 'Gulberg',
          category: { name: 'Plumber', nameRoman: 'Plumber', slug: 'plumber' },
        }),
        findMany: vi.fn().mockResolvedValue([{ id: 'job-1', pushWave: 1 }]),
        update: vi.fn().mockResolvedValue({}),
      },
      bid: { count: vi.fn().mockResolvedValue(offers), findMany: vi.fn().mockResolvedValue([]) },
    };
    const matching = { providersInReach: vi.fn().mockResolvedValue(reach) };
    const push = { sendToUsers: vi.fn().mockResolvedValue(1) };
    const gateway = { emitToUsers: vi.fn() };
    const alerts = new JobAlertsService(prisma as never, matching as never, push as never, gateway as never);
    return { prisma, matching, push, gateway, alerts };
  }

  it('shows a new job in the app to everyone it reaches and alerts the nearest wave on the phone', async () => {
    const { alerts, push, gateway, prisma } = setup(20);
    await alerts.jobPosted('job-1', { id: 'job-1' });
    expect(gateway.emitToUsers.mock.calls[0][0]).toHaveLength(20);
    expect(push.sendToUsers).toHaveBeenCalledTimes(WAVE_SIZE);
    expect(push.sendToUsers.mock.calls[0][0]).toEqual(['u0']);
    // Each provider's own distance, urgent wording, in all three languages.
    const text = push.sendToUsers.mock.calls[0][1];
    expect(text.ro.title).toBe('Fori kaam: Plumber');
    expect(text.ur.title).toContain('پلمبر');
    expect(text.en.body).toContain('1 km away');
    expect(prisma.job.update).toHaveBeenCalledWith({ where: { id: 'job-1' }, data: { pushWave: 1, pushedAt: expect.any(Date) } });
  });

  it('sends the next wave when offers are slow, skipping providers who already offered', async () => {
    const { alerts, push, matching, prisma } = setup(20, 1);
    prisma.bid.findMany.mockResolvedValue([{ providerId: 'p3' }]);
    expect(await alerts.sendDueWaves()).toBe(5);
    expect(matching.providersInReach.mock.calls[0][1]).toEqual(['p3']);
    expect(push.sendToUsers.mock.calls[0][0]).toEqual(['u15']);
  });

  it('stops the waves once the job has enough offers', async () => {
    const { alerts, push, prisma } = setup(40, 2);
    expect(await alerts.sendDueWaves()).toBe(0);
    expect(push.sendToUsers).not.toHaveBeenCalled();
    expect(prisma.job.update).toHaveBeenCalledWith({ where: { id: 'job-1' }, data: { pushWave: MAX_WAVES } });
  });
});

describe('geo', () => {
  it('measures about 111 km per degree of latitude', () => {
    expect(Math.round(haversineKm(31, 74, 32, 74))).toBe(111);
  });
});

describe('offerMatches', async () => {
  const { offerMatches } = await import('./offer-match.js');
  const offer = (id: string, providerId: string, kmNorth: number, joined = new Date('2025-01-01')) => ({
    id,
    providerId,
    job: { latitude: 31.52, longitude: 74.35, categoryId: 'cat-1' },
    provider: { lat: 31.52 + kmNorth / 111, lng: 74.35, createdAt: joined, providerServices: [{ categoryId: 'cat-1', experience: 5 }] },
  });

  it('ranks a provider by a work area they chose near the job, but shows the distance from home', async () => {
    const prisma = {
      review: { groupBy: vi.fn().mockResolvedValue([]) },
      bid: { groupBy: vi.fn().mockResolvedValue([]) },
      providerArea: { findMany: vi.fn().mockResolvedValue([{ providerId: 'travels', lat: 31.52, lng: 74.35, radiusKm: 10 }]) },
    };
    const m = await offerMatches(prisma as never, [offer('b1', 'travels', 40), offer('b2', 'home', 40)]);
    expect(Math.round(m.get('b1')!.distanceKm!)).toBe(40);
    expect(m.get('b1')!.score).toBeGreaterThan(m.get('b2')!.score);
  });

  it('scores each offer with distance and rating, so the near, well-reviewed provider leads', async () => {
    const prisma = {
      review: {
        groupBy: vi.fn().mockResolvedValue([
          { providerId: 'near', _avg: { ratingStar: 4.8 }, _count: { _all: 12 } },
          { providerId: 'far', _avg: { ratingStar: 4.9 }, _count: { _all: 12 } },
        ]),
      },
      bid: { groupBy: vi.fn().mockResolvedValue([]) },
      providerArea: { findMany: vi.fn().mockResolvedValue([]) },
    };
    const m = await offerMatches(prisma as never, [offer('b1', 'far', 12), offer('b2', 'near', 2)]);
    expect(m.get('b2')).toMatchObject({ distanceKm: 2, rating: 4.8, reviewCount: 12 });
    expect(m.get('b2')!.score).toBeGreaterThan(m.get('b1')!.score);
  });
});
