import type { CoinTransaction, CoinTxType, ProviderTokenWallet, TopUpRequest } from '@prisma/client';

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

/** One row of the append-only coin ledger. */
export interface CoinTransactionEntity {
  id: string;
  type: CoinTxType;
  /** + credit, - charge */
  delta: number;
  balanceAfter: number;
  jobId: string | null;
  bidId: string | null;
  bookingId: string | null;
  topUpId: string | null;
  jobTitle?: string;
  note: string;
  createdAt: Date;
}

export function toCoinTransactionEntity(
  row: CoinTransaction & { jobTitle?: string | null },
): CoinTransactionEntity {
  return {
    id: row.id,
    type: row.type,
    delta: row.delta,
    balanceAfter: row.balanceAfter,
    jobId: row.jobId,
    bidId: row.bidId,
    bookingId: row.bookingId,
    topUpId: row.topUpId,
    ...(row.jobTitle ? { jobTitle: row.jobTitle } : {}),
    note: row.note,
    createdAt: row.createdAt,
  };
}

export interface WalletHistoryEntity {
  providerId: string;
  balance: number;
  /** Coins held for offers the customer has not decided on yet (not in balance). */
  heldCoins: number;
  entries: CoinTransactionEntity[];
}

export interface TopUpRequestEntity {
  id: string;
  providerId: string;
  providerName?: string;
  providerPhone?: string;
  packId: string;
  coins: number;
  amountPkr: number;
  method: TopUpRequest['method'];
  reference: string;
  status: TopUpRequest['status'];
  adminNote: string;
  reviewedAt: Date | null;
  createdAt: Date;
}

export function toTopUpRequestEntity(
  row: TopUpRequest & { provider?: { user: { name: string; phone: string } } },
): TopUpRequestEntity {
  return {
    id: row.id,
    providerId: row.providerId,
    ...(row.provider ? { providerName: row.provider.user.name, providerPhone: row.provider.user.phone } : {}),
    packId: row.packId,
    coins: row.coins,
    amountPkr: row.amountPkr,
    method: row.method,
    reference: row.reference,
    status: row.status,
    adminNote: row.adminNote,
    reviewedAt: row.reviewedAt,
    createdAt: row.createdAt,
  };
}
