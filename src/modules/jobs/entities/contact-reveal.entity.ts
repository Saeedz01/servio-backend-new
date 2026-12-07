import type { ContactReveal } from '@prisma/client';

// What POST /jobs/:id/reveal returns: the seeker's real phone, plus
// the reveal record behind it. This is the ONLY job response that
// carries real digits — every other job/bid response masks the phone.
// tokensCharged is 1 on the first reveal for a seeker–provider pair
// and 0 on every later reveal for the same pair, which is free.
// expiresAt bounds PHONE VISIBILITY only: null means the reveal
// predates expiry (grandfathered, visible forever); a past
// expiresAt means the number is hidden again until a re-reveal.
export interface ContactRevealEntity {
  id: string;
  jobId: string | null;
  providerId: string;
  seekerId: string;
  phone: string;
  tokensCharged: number;
  alreadyRevealed: boolean;
  walletBalance: number | null;
  expiresAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
}

// Whether a reveal row still grants phone visibility: a NULL
// expiresAt (grandfathered) or one still in the future. Used by
// the reveal endpoint's pair check, so an expired reveal falls
// through to the charge path instead of returning free.
export function isRevealActive(reveal: { expiresAt: Date | null }): boolean {
  return reveal.expiresAt === null || reveal.expiresAt.getTime() > Date.now();
}

// Converts a ContactReveal row into the reveal response. The phone
// is passed in separately: the row never stores it.
export function toContactRevealEntity(
  reveal: ContactReveal,
  phone: string,
  alreadyRevealed: boolean,
  walletBalance: number | null,
): ContactRevealEntity {
  return {
    id: reveal.id,
    jobId: reveal.jobId,
    providerId: reveal.providerId,
    seekerId: reveal.seekerId,
    phone,
    tokensCharged: alreadyRevealed ? 0 : reveal.tokensCharged,
    alreadyRevealed,
    walletBalance,
    expiresAt: reveal.expiresAt ?? null,
    createdAt: reveal.createdAt,
    updatedAt: reveal.updatedAt,
  };
}
