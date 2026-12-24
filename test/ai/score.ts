// Scores one understanding against a gold case. Shared by the text
// eval (scripts/ai-eval.ts) and the speech eval (scripts/stt-eval.ts).
import type { UnderstandResult } from '../../src/modules/ai/job-understanding/job-understanding.service.js';
import type { GoldCase } from './job-understanding.gold.js';

export type Field = 'category' | 'request' | 'day' | 'time' | 'urgent' | 'budget';
export const FIELDS: Field[] = ['category', 'request', 'day', 'time', 'urgent', 'budget'];

/** Today in the gold set (Pakistan time). */
const GOLD_TODAY = '2026-12-24';

export function scoreCase(g: GoldCase, r: UnderstandResult): { misses: Field[]; critical: string[] } {
  const misses: Field[] = [];
  const critical: string[] = [];
  // Category: right, or rightly none. A wrong category the app marks as
  // understood is critical: the seeker may not notice it.
  if (g.category === null) {
    if (r.categoryId && r.detected.includes('category')) {
      misses.push('category');
      critical.push(`chose ${r.categorySlug} for a non-request`);
    }
  } else if (!r.categorySlug || !g.category.includes(r.categorySlug)) {
    misses.push('category');
    if (r.categorySlug && r.detected.includes('category')) critical.push(`wrong category ${r.categorySlug} (sure)`);
  }
  if (g.notRequest !== undefined && g.notRequest === r.isServiceRequest) misses.push('request');
  if (g.dayOffset !== undefined && g.dayOffset !== 'any') {
    const got = r.preferredDate
      ? Math.round((Date.parse(r.preferredDate) - Date.parse(GOLD_TODAY)) / 86_400_000)
      : r.urgency === 'NOW' || r.urgency === 'TODAY'
        ? 0
        : null;
    if (got !== g.dayOffset) {
      misses.push('day');
      if (got !== null && g.dayOffset !== null) critical.push(`wrong day ${got} (meant ${g.dayOffset})`);
    }
  } else if (g.dayOffset === undefined && r.urgency && r.urgency !== 'NOW') {
    // No day said: one set anyway is invented.
    misses.push('day');
    critical.push(`invented day (${r.urgency} ${r.preferredDate ?? ''})`);
  }
  if (g.timeSlot !== 'any') {
    const want = g.timeSlot ?? null;
    if ((r.timeSlot ?? null) !== want) {
      misses.push('time');
      if (r.timeSlot && want === null) critical.push(`invented time ${r.timeSlot}`);
    }
  }
  if (g.urgent !== undefined ? (r.urgency === 'NOW') !== g.urgent : r.urgency === 'NOW') misses.push('urgent');
  const wantMin = g.budgetMin ?? null;
  const wantMax = g.budgetMax ?? null;
  if (r.budgetMin !== wantMin || r.budgetMax !== wantMax) {
    misses.push('budget');
    if (wantMin === null && wantMax === null) critical.push(`invented budget ${r.budgetMin}-${r.budgetMax}`);
  }
  return { misses, critical };
}
