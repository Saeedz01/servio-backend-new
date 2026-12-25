import type { PrismaService } from '../../prisma/prisma.service.js';

/**
 * Pairs whose numbers are visible right now: the customer hired the
 * provider and the contact window (contactVisibilityDays) has not ended.
 * Keys are `${seekerId}:${providerId}`.
 */
export async function activeContactPairs(
  prisma: PrismaService,
  pairs: { seekerId: string; providerId: string }[],
): Promise<Set<string>> {
  const active = new Set<string>();
  if (pairs.length === 0) return active;
  const reveals = await prisma.contactReveal.findMany({
    where: { OR: pairs.map((p) => ({ seekerId: p.seekerId, providerId: p.providerId })) },
    select: { seekerId: true, providerId: true, expiresAt: true },
  });
  const now = Date.now();
  for (const r of reveals) {
    if (r.expiresAt === null || r.expiresAt.getTime() > now) active.add(`${r.seekerId}:${r.providerId}`);
  }
  return active;
}
