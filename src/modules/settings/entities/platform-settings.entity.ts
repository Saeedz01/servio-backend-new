import type { PlatformSettings } from '@prisma/client';
import {
  MIN_LEAD_FEE_COINS,
  cheapestCoinPricePkr,
  parseCoinPacks,
  parseLeadFeeTiers,
  type CoinPack,
  type LeadFeeTier,
} from '../../wallets/pricing.js';

export const DEFAULT_WELCOME_COINS = 100;
export const DEFAULT_MAX_BIDS_PER_JOB = 5;
export const DEFAULT_JOB_EXPIRY_DAYS = 7;

export interface PlatformSettingsEntity {
  suspensionDurationDays: number;
  contactVisibilityDays: number;
  maxPrimarySubcategories: number;
  maxSecondarySubcategories: number;
  welcomeCoins: number;
  maxBidsPerJob: number;
  jobExpiryDays: number;
  leadFeeTiers: LeadFeeTier[];
  coinPacks: CoinPack[];
  minLeadFeeCoins: number;
  updatedAt: Date | null;
  updatedBy: string | null;
}

/** What any signed-in user (and the public pricing page) may see. */
export interface CoinEconomyEntity {
  welcomeCoins: number;
  maxBidsPerJob: number;
  jobExpiryDays: number;
  leadFeeTiers: LeadFeeTier[];
  coinPacks: CoinPack[];
  minLeadFeeCoins: number;
  coinPricePkrFrom: number;
}

export function toPlatformSettingsEntity(
  row: PlatformSettings | null,
  defaults: {
    suspensionDurationDays: number;
    contactVisibilityDays: number;
    maxPrimarySubcategories: number;
    maxSecondarySubcategories: number;
  },
): PlatformSettingsEntity {
  return {
    suspensionDurationDays: row?.suspensionDurationDays ?? defaults.suspensionDurationDays,
    contactVisibilityDays: row?.contactVisibilityDays ?? defaults.contactVisibilityDays,
    maxPrimarySubcategories: row?.maxPrimarySubcategories ?? defaults.maxPrimarySubcategories,
    maxSecondarySubcategories: row?.maxSecondarySubcategories ?? defaults.maxSecondarySubcategories,
    welcomeCoins: row?.welcomeCoins ?? DEFAULT_WELCOME_COINS,
    maxBidsPerJob: row?.maxBidsPerJob ?? DEFAULT_MAX_BIDS_PER_JOB,
    jobExpiryDays: row?.jobExpiryDays ?? DEFAULT_JOB_EXPIRY_DAYS,
    leadFeeTiers: parseLeadFeeTiers(row?.leadFeeTiers),
    coinPacks: parseCoinPacks(row?.coinPacks),
    minLeadFeeCoins: MIN_LEAD_FEE_COINS,
    updatedAt: row?.updatedAt ?? null,
    updatedBy: row?.updatedBy ?? null,
  };
}

export function toCoinEconomyEntity(settings: PlatformSettingsEntity): CoinEconomyEntity {
  return {
    welcomeCoins: settings.welcomeCoins,
    maxBidsPerJob: settings.maxBidsPerJob,
    jobExpiryDays: settings.jobExpiryDays,
    leadFeeTiers: settings.leadFeeTiers,
    coinPacks: settings.coinPacks,
    minLeadFeeCoins: settings.minLeadFeeCoins,
    coinPricePkrFrom: cheapestCoinPricePkr(settings.coinPacks),
  };
}
