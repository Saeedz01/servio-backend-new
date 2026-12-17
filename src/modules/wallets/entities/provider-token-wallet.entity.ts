import type { ProviderTokenWallet } from '@prisma/client';

export const MONTHLY_PROVIDER_COINS = 40;

export interface ProviderTokenWalletEntity {
  id: string;
  providerId: string;
  balance: number;
  createdAt: Date;
  updatedAt: Date;
}

export function toProviderTokenWalletEntity(row: ProviderTokenWallet): ProviderTokenWalletEntity {
  return {
    id: row.id,
    providerId: row.providerId,
    balance: row.balance,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

/** One derived coin movement. There is no ledger table: history is
 *  derived from the records each charge already writes (wallet
 *  creation, booking contactUnlocked, contact_reveals rows), so
 *  every going-forward spend appears here without a migration. */
export interface WalletHistoryEntry {
  id: string;
  kind: 'starter' | 'booking_unlock' | 'contact_reveal' | 'job_award';
  amount: number;
  at: Date;
  serviceTitle?: string;
  jobTitle?: string;
  seekerName?: string;
}

export interface WalletHistoryEntity {
  providerId: string;
  balance: number;
  entries: WalletHistoryEntry[];
  /** balance minus the sum of derived entries. Non-zero means some
   *  past movement left no record (monthly refill reset, a reveal
   *  row refreshed after expiry overwriting its first charge, or a
   *  bare spend call); the UI shows it as one honest line instead
   *  of history silently disagreeing with the balance. */
  unrecordedDifference: number;
}
