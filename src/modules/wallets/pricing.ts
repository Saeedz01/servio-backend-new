import { z } from 'zod';

// Coin economy.
//
// Providers pay coins to BID on a job (and to accept a direct
// booking). The price is fixed when the job is posted and depends on
// what the job is worth: the seeker's budget picks a tier; with no
// budget, the category's default fee applies, else a platform
// default. Nothing ever costs less than MIN_LEAD_FEE_COINS, so only
// serious providers bid. Coins are sold in packs priced so a single
// coin is cheap (≈ PKR 2–3) and balances feel generous.

export const MIN_LEAD_FEE_COINS = 10;
/** Fee for a job with no budget in a category without its own fee. */
export const UNKNOWN_BUDGET_FEE_COINS = 15;

export const leadFeeTierSchema = z.object({
  upToPkr: z.number().int().positive().nullable(),
  coins: z.number().int().min(MIN_LEAD_FEE_COINS).max(10_000),
});
export const leadFeeTiersSchema = z
  .array(leadFeeTierSchema)
  .min(1)
  .max(10)
  .refine((tiers) => tiers[tiers.length - 1].upToPkr === null, 'The last tier must have no upper limit (upToPkr: null).')
  .refine(
    (tiers) =>
      tiers.slice(0, -1).every((t, i) => t.upToPkr !== null && (i === 0 || t.upToPkr > (tiers[i - 1].upToPkr ?? 0))),
    'Tiers must be in ascending order of upToPkr.',
  );
export type LeadFeeTier = z.infer<typeof leadFeeTierSchema>;

export const coinPackSchema = z.object({
  id: z.string().trim().regex(/^[a-z0-9-]{2,30}$/),
  coins: z.number().int().positive().max(100_000),
  bonusCoins: z.number().int().min(0).max(100_000),
  pricePkr: z.number().int().positive().max(1_000_000),
});
export const coinPacksSchema = z
  .array(coinPackSchema)
  .min(1)
  .max(8)
  .refine((packs) => new Set(packs.map((p) => p.id)).size === packs.length, 'Pack ids must be unique.');
export type CoinPack = z.infer<typeof coinPackSchema>;

export const DEFAULT_LEAD_FEE_TIERS: LeadFeeTier[] = [
  { upToPkr: 2000, coins: 10 },
  { upToPkr: 5000, coins: 15 },
  { upToPkr: 15000, coins: 25 },
  { upToPkr: null, coins: 40 },
];

export const DEFAULT_COIN_PACKS: CoinPack[] = [
  { id: 'starter', coins: 100, bonusCoins: 0, pricePkr: 299 },
  { id: 'popular', coins: 250, bonusCoins: 25, pricePkr: 699 },
  { id: 'pro', coins: 600, bonusCoins: 100, pricePkr: 1499 },
];

/** Stored JSON → validated tiers, falling back to the defaults. */
export function parseLeadFeeTiers(value: unknown): LeadFeeTier[] {
  const parsed = leadFeeTiersSchema.safeParse(value);
  return parsed.success ? parsed.data : DEFAULT_LEAD_FEE_TIERS;
}

export function parseCoinPacks(value: unknown): CoinPack[] {
  const parsed = coinPacksSchema.safeParse(value);
  return parsed.success ? parsed.data : DEFAULT_COIN_PACKS;
}

export interface LeadFeeInput {
  budgetMin?: number | null;
  budgetMax?: number | null;
  /** service_categories.lead_fee_coins */
  categoryFee?: number | null;
  tiers: LeadFeeTier[];
}

/** Coins a provider pays to bid on (or accept) a job with this budget. */
export function leadFeeFor({ budgetMin, budgetMax, categoryFee, tiers }: LeadFeeInput): number {
  const budget = budgetMax ?? budgetMin ?? null;
  let coins: number;
  if (budget !== null && budget > 0) {
    const tier = tiers.find((t) => t.upToPkr === null || budget <= t.upToPkr) ?? tiers[tiers.length - 1];
    coins = tier.coins;
    // A category that is always expensive work never prices below its own fee.
    if (categoryFee) coins = Math.max(coins, categoryFee);
  } else {
    coins = categoryFee ?? UNKNOWN_BUDGET_FEE_COINS;
  }
  return Math.max(MIN_LEAD_FEE_COINS, Math.round(coins));
}

/** The fee actually charged for a job: never below the minimum, even
 *  for a job stored with less (older rows, or a bad admin setting). */
export function chargeableLeadFee(stored: number | null | undefined): number {
  return Math.max(MIN_LEAD_FEE_COINS, Math.round(stored ?? 0));
}

/** Rounded PKR value of one coin in the cheapest-per-coin pack, for display. */
export function cheapestCoinPricePkr(packs: CoinPack[]): number {
  const perCoin = packs.map((p) => p.pricePkr / (p.coins + p.bonusCoins));
  return Math.round(Math.min(...perCoin) * 100) / 100;
}
