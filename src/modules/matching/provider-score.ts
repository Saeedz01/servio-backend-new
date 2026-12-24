// ONE score for "how good a match is this provider for this job",
// used everywhere providers are ranked: the providers shown while a
// customer writes a job, the order of offers on a job, and who is
// alerted first. Higher is better. Parts:
//  - distance: nearer is better (the strongest part);
//  - rating: only counts as much as there are reviews behind it;
//  - experience in this category, capped;
//  - finished jobs on Servio, capped;
//  - new providers (joined in the last 30 days, few jobs yet) get a
//    small boost, so they can win their first jobs and stay.

export interface ScoreInput {
  distanceKm: number | null;
  rating: number | null;
  reviewCount: number;
  experienceYears: number;
  completedJobs?: number;
  joinedAt?: Date | null;
  now?: Date;
}

const NEUTRAL_RATING = 3.8;
const NEW_PROVIDER_DAYS = 30;

export function providerScore(p: ScoreInput): number {
  const distance = p.distanceKm ?? 40;
  const confidence = Math.min(p.reviewCount, 20) / 20;
  const rating = ((p.rating ?? NEUTRAL_RATING) - NEUTRAL_RATING) * 2 * (0.3 + confidence);
  const experience = Math.min(p.experienceYears, 15) * 0.1;
  const completed = Math.min(p.completedJobs ?? 0, 50) * 0.03;
  return -distance * 0.5 + rating + experience + completed + newProviderBoost(p);
}

function newProviderBoost(p: ScoreInput): number {
  if (!p.joinedAt || (p.completedJobs ?? 0) >= 3) return 0;
  const days = ((p.now ?? new Date()).getTime() - p.joinedAt.getTime()) / 86_400_000;
  return days >= 0 && days <= NEW_PROVIDER_DAYS ? 1.5 : 0;
}
