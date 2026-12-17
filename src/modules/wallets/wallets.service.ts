import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { PrismaService } from '../../prisma/prisma.service.js';
import { CONTACT_UNLOCK_TOKEN_COST } from '../../common/contact-unlock-cost.js';
import {
  MONTHLY_PROVIDER_COINS,
  toProviderTokenWalletEntity,
  type ProviderTokenWalletEntity,
  type WalletHistoryEntity,
  type WalletHistoryEntry,
} from './entities/provider-token-wallet.entity.js';

function sameCalendarMonth(a: Date, b: Date): boolean {
  return a.getUTCFullYear() === b.getUTCFullYear() && a.getUTCMonth() === b.getUTCMonth();
}

@Injectable()
export class WalletsService {
  constructor(private readonly prisma: PrismaService) {}

  /** Create a wallet at 40 coins when a provider is registered. */
  async createForProvider(providerId: string): Promise<ProviderTokenWalletEntity> {
    const provider = await this.prisma.provider.findUnique({ where: { id: providerId } });
    if (!provider) {
      throw new NotFoundException(`Provider "${providerId}" was not found.`);
    }
    const existing = await this.prisma.providerTokenWallet.findUnique({ where: { providerId } });
    if (existing) return toProviderTokenWalletEntity(existing);
    const row = await this.prisma.providerTokenWallet.create({
      data: { providerId, balance: MONTHLY_PROVIDER_COINS },
    });
    return toProviderTokenWalletEntity(row);
  }

  /**
   * Load a provider wallet. Missing wallets are created at 40.
   * Once per calendar month the balance is reset to the monthly 40-coin allowance.
   */
  async getOrEnsureForProvider(providerId: string): Promise<ProviderTokenWalletEntity> {
    const provider = await this.prisma.provider.findUnique({ where: { id: providerId } });
    if (!provider) {
      throw new NotFoundException(`Provider "${providerId}" was not found.`);
    }

    let row = await this.prisma.providerTokenWallet.findUnique({ where: { providerId } });
    if (!row) {
      row = await this.prisma.providerTokenWallet.create({
        data: { providerId, balance: MONTHLY_PROVIDER_COINS },
      });
      return toProviderTokenWalletEntity(row);
    }

    // New calendar month → restore the monthly 40-coin allowance.
    // Mid-month spends bump updatedAt, so they are not refilled again.
    if (!sameCalendarMonth(row.updatedAt, new Date())) {
      row = await this.prisma.providerTokenWallet.update({
        where: { id: row.id },
        data: { balance: MONTHLY_PROVIDER_COINS },
      });
    }

    return toProviderTokenWalletEntity(row);
  }

  /** Reset every provider wallet to 40 coins (monthly cron / admin). */
  async refillAllMonthly(): Promise<{ updated: number }> {
    const result = await this.prisma.providerTokenWallet.updateMany({
      data: { balance: MONTHLY_PROVIDER_COINS },
    });
    return { updated: result.count };
  }

  /**
   * Coin history derived from the records each charge already
   * writes — there is no ledger table and no migration: wallet
   * creation (+40 starter), every booking whose contact was
   * unlocked (-1, any later status), and every charged
   * contact_reveals row (job reveal or bid award, -tokensCharged).
   * Newest first; the starter row is oldest so it lands last.
   * Movements that left no record (monthly refill reset, an
   * expired reveal row refreshed over its first charge, a bare
   * spend call) surface as unrecordedDifference, never silently.
   */
  async historyForProvider(providerId: string): Promise<WalletHistoryEntity> {
    const wallet = await this.getOrEnsureForProvider(providerId);
    const [bookings, reveals] = await Promise.all([
      this.prisma.booking.findMany({
        where: { contactUnlocked: true, service: { is: { providerId } } },
        include: { service: { select: { title: true } } },
        orderBy: { updatedAt: 'desc' },
      }),
      this.prisma.contactReveal.findMany({
        where: { providerId, tokensCharged: { gt: 0 } },
        include: {
          job: { select: { title: true } },
          seeker: { select: { name: true } },
        },
        orderBy: { updatedAt: 'desc' },
      }),
    ]);
    const entries: WalletHistoryEntry[] = [
      {
        id: `starter-${wallet.id}`,
        kind: 'starter' as const,
        amount: MONTHLY_PROVIDER_COINS,
        at: wallet.createdAt,
      },
      ...bookings.map((b): WalletHistoryEntry => ({
        id: `booking-${b.id}`,
        kind: 'booking_unlock',
        amount: -CONTACT_UNLOCK_TOKEN_COST,
        at: b.updatedAt,
        serviceTitle: b.service?.title || undefined,
      })),
      ...reveals.map((r): WalletHistoryEntry => ({
        id: `reveal-${r.id}`,
        kind: r.jobId ? 'contact_reveal' : 'job_award',
        amount: -r.tokensCharged,
        at: r.updatedAt,
        jobTitle: r.job?.title || undefined,
        seekerName: r.seeker?.name || undefined,
      })),
    ].sort((a, b) => b.at.getTime() - a.at.getTime() || (a.kind === 'starter' ? 1 : -1));
    const sum = entries.reduce((total, e) => total + e.amount, 0);
    return {
      providerId,
      balance: wallet.balance,
      entries,
      unrecordedDifference: wallet.balance - sum,
    };
  }

  async findAll(): Promise<ProviderTokenWalletEntity[]> {
    const rows = await this.prisma.providerTokenWallet.findMany({ orderBy: { createdAt: 'desc' } });
    return rows.map(toProviderTokenWalletEntity);
  }

  /**
   * Deduct the contact-unlock price: exactly 1 coin, always.
   * The `amount` argument is accepted for API compatibility but
   * its value is ignored — no caller or stored setting can make
   * an unlock cost more (or less) than CONTACT_UNLOCK_TOKEN_COST.
   * Applies the monthly refill first, then charges with a
   * conditional decrement so concurrent spends cannot overdraw.
   */
  async spend(providerId: string, amount = CONTACT_UNLOCK_TOKEN_COST): Promise<ProviderTokenWalletEntity> {
    if (!Number.isInteger(amount) || amount < 1) {
      throw new BadRequestException('Spend amount must be a positive integer.');
    }
    const wallet = await this.getOrEnsureForProvider(providerId);
    const spent = await this.prisma.providerTokenWallet.updateMany({
      where: { providerId, balance: { gte: CONTACT_UNLOCK_TOKEN_COST } },
      data: { balance: { decrement: CONTACT_UNLOCK_TOKEN_COST } },
    });
    if (spent.count < 1) {
      throw new BadRequestException(
        `Insufficient coins. Need ${CONTACT_UNLOCK_TOKEN_COST}, have ${wallet.balance}.`,
      );
    }
    const row = await this.prisma.providerTokenWallet.findUnique({ where: { providerId } });
    if (!row) {
      throw new NotFoundException(`Wallet for provider "${providerId}" was not found.`);
    }
    return toProviderTokenWalletEntity(row);
  }
}
