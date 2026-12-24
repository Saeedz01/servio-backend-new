import { describe, expect, it } from 'vitest';
import {
  DEFAULT_COIN_PACKS,
  DEFAULT_LEAD_FEE_TIERS,
  MIN_LEAD_FEE_COINS,
  cheapestCoinPricePkr,
  leadFeeFor,
  leadFeeTiersSchema,
  parseCoinPacks,
  parseLeadFeeTiers,
} from './pricing.js';

const tiers = DEFAULT_LEAD_FEE_TIERS;

describe('leadFeeFor', () => {
  it.each([
    [500, 10],
    [2000, 10],
    [2001, 15],
    [5000, 15],
    [12000, 25],
    [15000, 25],
    [15001, 40],
    [250000, 40],
  ])('budget %i PKR → %i coins', (budgetMax, coins) => {
    expect(leadFeeFor({ budgetMax, tiers })).toBe(coins);
  });

  it('uses budgetMin when there is no max', () => {
    expect(leadFeeFor({ budgetMin: 8000, tiers })).toBe(25);
  });

  it('uses the category fee when there is no budget', () => {
    expect(leadFeeFor({ categoryFee: 25, tiers })).toBe(25);
  });

  it('uses the unknown-budget default without budget or category fee', () => {
    expect(leadFeeFor({ tiers })).toBe(15);
  });

  it('never prices an expensive category below its own fee', () => {
    expect(leadFeeFor({ budgetMax: 1000, categoryFee: 25, tiers })).toBe(25);
  });

  it(`never goes below ${MIN_LEAD_FEE_COINS} coins`, () => {
    expect(leadFeeFor({ budgetMax: 100, tiers: [{ upToPkr: null, coins: 1 }] })).toBe(MIN_LEAD_FEE_COINS);
    expect(leadFeeFor({ categoryFee: 2, tiers })).toBe(MIN_LEAD_FEE_COINS);
  });

  it('treats a zero budget as no budget', () => {
    expect(leadFeeFor({ budgetMax: 0, tiers })).toBe(15);
  });
});

describe('tier and pack validation', () => {
  it('accepts the defaults', () => {
    expect(leadFeeTiersSchema.safeParse(DEFAULT_LEAD_FEE_TIERS).success).toBe(true);
  });
  it('requires an open-ended last tier', () => {
    expect(leadFeeTiersSchema.safeParse([{ upToPkr: 5000, coins: 10 }]).success).toBe(false);
  });
  it('requires ascending tiers', () => {
    const bad = [
      { upToPkr: 5000, coins: 10 },
      { upToPkr: 2000, coins: 15 },
      { upToPkr: null, coins: 20 },
    ];
    expect(leadFeeTiersSchema.safeParse(bad).success).toBe(false);
  });
  it('rejects tiers under the minimum fee', () => {
    expect(leadFeeTiersSchema.safeParse([{ upToPkr: null, coins: 5 }]).success).toBe(false);
  });
  it('falls back to defaults for broken stored JSON', () => {
    expect(parseLeadFeeTiers('nonsense')).toEqual(DEFAULT_LEAD_FEE_TIERS);
    expect(parseCoinPacks([{ id: 'x' }])).toEqual(DEFAULT_COIN_PACKS);
  });
});

describe('cheapestCoinPricePkr', () => {
  it('is the best per-coin price across packs', () => {
    // pro: 1499 / 700 ≈ 2.14
    expect(cheapestCoinPricePkr(DEFAULT_COIN_PACKS)).toBe(2.14);
  });
});
