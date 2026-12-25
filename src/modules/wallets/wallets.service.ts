import {
  BadRequestException,
  ConflictException,
  HttpException,
  HttpStatus,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { Prisma, type CoinTxType } from '@prisma/client';
import { PrismaService } from '../../prisma/prisma.service.js';
import { SettingsService } from '../settings/settings.service.js';
import {
  toCoinTransactionEntity,
  toProviderTokenWalletEntity,
  toTopUpRequestEntity,
  type ProviderTokenWalletEntity,
  type TopUpRequestEntity,
  type WalletHistoryEntity,
} from './entities/provider-token-wallet.entity.js';
import type { CreateTopUpDto, ReviewTopUpDto, AdjustCoinsDto, ListTopUpsQuery } from './dto/wallet.dto.js';

type Tx = Prisma.TransactionClient;

export interface LedgerRefs {
  jobId?: string | null;
  bidId?: string | null;
  bookingId?: string | null;
  topUpId?: string | null;
  note?: string;
  createdById?: string | null;
}

/** 402 with a stable code so the app can open the "buy coins" sheet. */
export class InsufficientCoinsException extends HttpException {
  constructor(needed: number, balance: number) {
    super(
      {
        message: `You need ${needed} coins for this, you have ${balance}. Buy coins to continue.`,
        code: 'INSUFFICIENT_COINS',
        needed,
        balance,
      },
      HttpStatus.PAYMENT_REQUIRED,
    );
  }
}

// Every coin movement goes through charge()/credit() inside the
// caller's transaction: a conditional balance update (no overdraw,
// even under concurrency) plus one append-only coin_transactions row.
// The (type, bidId|bookingId|topUpId) unique keys make each movement
// happen at most once, so a retried refund or approval cannot pay twice.
@Injectable()
export class WalletsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly settings: SettingsService,
  ) {}

  /** Wallet + welcome bonus for a new provider (idempotent). */
  async createForProvider(providerId: string, tx?: Tx): Promise<ProviderTokenWalletEntity> {
    const run = async (client: Tx) => {
      const existing = await client.providerTokenWallet.findUnique({ where: { providerId } });
      if (existing) return toProviderTokenWalletEntity(existing);
      const { welcomeCoins } = await this.settings.getSettings(client);
      await client.providerTokenWallet.create({ data: { providerId, balance: 0 } });
      if (welcomeCoins > 0) {
        await this.credit(client, providerId, welcomeCoins, 'WELCOME_BONUS', { note: 'Welcome bonus' });
      }
      const row = await client.providerTokenWallet.findUniqueOrThrow({ where: { providerId } });
      return toProviderTokenWalletEntity(row);
    };
    return tx ? run(tx) : this.prisma.$transaction(run);
  }

  async getForProvider(providerId: string): Promise<ProviderTokenWalletEntity> {
    const row = await this.prisma.providerTokenWallet.findUnique({ where: { providerId } });
    if (row) return toProviderTokenWalletEntity(row);
    const provider = await this.prisma.provider.findUnique({ where: { id: providerId }, select: { id: true } });
    if (!provider) throw new NotFoundException('Provider not found.');
    return this.createForProvider(providerId);
  }

  async balanceOf(providerId: string): Promise<number> {
    return (await this.getForProvider(providerId)).balance;
  }

  /** Takes coins or throws 402 INSUFFICIENT_COINS. Returns the new balance. */
  async charge(tx: Tx, providerId: string, coins: number, type: CoinTxType, refs: LedgerRefs = {}): Promise<number> {
    if (!Number.isSafeInteger(coins) || coins <= 0) {
      throw new BadRequestException('Charge must be a positive whole number of coins.');
    }
    const rows = await tx.$queryRaw<{ balance: number }[]>`
      UPDATE "provider_token_wallet"
         SET "balance" = "balance" - ${coins}, "updated_at" = NOW()
       WHERE "provider_id" = ${providerId}::uuid AND "balance" >= ${coins}
   RETURNING "balance"`;
    if (rows.length === 0) {
      const wallet = await tx.providerTokenWallet.findUnique({ where: { providerId } });
      throw new InsufficientCoinsException(coins, wallet?.balance ?? 0);
    }
    const balanceAfter = rows[0].balance;
    await this.record(tx, providerId, type, -coins, balanceAfter, refs);
    return balanceAfter;
  }

  /** Adds coins. Returns the new balance. */
  async credit(tx: Tx, providerId: string, coins: number, type: CoinTxType, refs: LedgerRefs = {}): Promise<number> {
    if (!Number.isSafeInteger(coins) || coins <= 0) {
      throw new BadRequestException('Credit must be a positive whole number of coins.');
    }
    const rows = await tx.$queryRaw<{ balance: number }[]>`
      UPDATE "provider_token_wallet"
         SET "balance" = "balance" + ${coins}, "updated_at" = NOW()
       WHERE "provider_id" = ${providerId}::uuid
   RETURNING "balance"`;
    if (rows.length === 0) throw new NotFoundException('Wallet not found.');
    const balanceAfter = rows[0].balance;
    await this.record(tx, providerId, type, coins, balanceAfter, refs);
    return balanceAfter;
  }

  /**
   * Gives back the coins held for an offer that was not hired (lost,
   * withdrawn, cancelled, expired). Once only, and never after the
   * hold was taken by a hire. Returns the coins given back.
   */
  async releaseBidFee(
    tx: Tx,
    bid: { id: string; providerId: string; jobId: string; feeCoins: number },
    note: string,
    createdById?: string | null,
  ): Promise<number> {
    if (bid.feeCoins <= 0) return 0;
    const marked = await tx.bid.updateMany({
      where: { id: bid.id, feeRefundedAt: null, feeChargedAt: null },
      data: { feeRefundedAt: new Date() },
    });
    if (marked.count !== 1) return 0;
    await this.credit(tx, bid.providerId, bid.feeCoins, 'HOLD_RELEASE', {
      bidId: bid.id,
      jobId: bid.jobId,
      note,
      createdById: createdById ?? null,
    });
    return bid.feeCoins;
  }

  /**
   * The customer hired this offer: the held coins become the charge.
   * No balance change (they left the balance when held); the ledger
   * gets a 0-coin HIRE_FEE row so the history reads "charged".
   */
  async captureBidHold(tx: Tx, bid: { id: string; providerId: string; jobId: string; feeCoins: number }): Promise<void> {
    if (bid.feeCoins <= 0) return;
    const marked = await tx.bid.updateMany({
      where: { id: bid.id, feeRefundedAt: null, feeChargedAt: null },
      data: { feeChargedAt: new Date() },
    });
    if (marked.count !== 1) return;
    const wallet = await tx.providerTokenWallet.findUnique({ where: { providerId: bid.providerId } });
    await this.record(tx, bid.providerId, 'HIRE_FEE', 0, wallet?.balance ?? 0, {
      bidId: bid.id,
      jobId: bid.jobId,
      note: `${bid.feeCoins} coins for a job you got`,
    });
  }

  /** Coins held for offers still waiting for the customer's choice. */
  async heldCoins(providerId: string): Promise<number> {
    const sum = await this.prisma.bid.aggregate({
      where: { providerId, status: 'PENDING', feeRefundedAt: null, feeChargedAt: null },
      _sum: { feeCoins: true },
    });
    return sum._sum.feeCoins ?? 0;
  }

  private async record(tx: Tx, providerId: string, type: CoinTxType, delta: number, balanceAfter: number, refs: LedgerRefs) {
    try {
      await tx.coinTransaction.create({
        data: {
          providerId,
          type,
          delta,
          balanceAfter,
          jobId: refs.jobId ?? null,
          bidId: refs.bidId ?? null,
          bookingId: refs.bookingId ?? null,
          topUpId: refs.topUpId ?? null,
          note: refs.note ?? '',
          createdById: refs.createdById ?? null,
        },
      });
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
        // The transaction rolls back, so the balance change is undone too.
        throw new ConflictException({ message: 'This coin movement was already recorded.', code: 'DUPLICATE_COIN_MOVEMENT' });
      }
      throw error;
    }
  }

  async historyForProvider(providerId: string, limit = 100): Promise<WalletHistoryEntity> {
    const wallet = await this.getForProvider(providerId);
    const rows = await this.prisma.coinTransaction.findMany({
      where: { providerId },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take: Math.min(Math.max(limit, 1), 500),
    });
    const jobIds = [...new Set(rows.map((r) => r.jobId).filter((id): id is string => !!id))];
    const jobs = jobIds.length
      ? await this.prisma.job.findMany({ where: { id: { in: jobIds } }, select: { id: true, title: true } })
      : [];
    const titles = new Map(jobs.map((j) => [j.id, j.title]));
    return {
      providerId,
      balance: wallet.balance,
      heldCoins: await this.heldCoins(providerId),
      entries: rows.map((r) => toCoinTransactionEntity({ ...r, jobTitle: r.jobId ? titles.get(r.jobId) : null })),
    };
  }

  async findAll(): Promise<ProviderTokenWalletEntity[]> {
    const rows = await this.prisma.providerTokenWallet.findMany({ orderBy: { createdAt: 'desc' } });
    return rows.map(toProviderTokenWalletEntity);
  }

  // ---- Top-ups: provider pays by JazzCash/Easypaisa/bank, admin approves ----

  async createTopUp(dto: CreateTopUpDto): Promise<TopUpRequestEntity> {
    const { coinPacks } = await this.settings.getSettings();
    const pack = coinPacks.find((p) => p.id === dto.packId);
    if (!pack) throw new BadRequestException('Unknown coin pack.');
    const pending = await this.prisma.topUpRequest.count({ where: { providerId: dto.providerId, status: 'PENDING' } });
    if (pending >= 3) {
      throw new HttpException(
        { message: 'You already have 3 top-ups waiting for approval.', code: 'TOPUP_PENDING_LIMIT' },
        HttpStatus.TOO_MANY_REQUESTS,
      );
    }
    try {
      const row = await this.prisma.topUpRequest.create({
        data: {
          providerId: dto.providerId,
          packId: pack.id,
          coins: pack.coins + pack.bonusCoins,
          amountPkr: pack.pricePkr,
          method: dto.method,
          reference: dto.reference,
        },
      });
      return toTopUpRequestEntity(row);
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
        throw new ConflictException({ message: 'This transaction ID was already submitted.', code: 'TOPUP_REFERENCE_USED' });
      }
      throw error;
    }
  }

  async listTopUps(query: ListTopUpsQuery): Promise<TopUpRequestEntity[]> {
    const rows = await this.prisma.topUpRequest.findMany({
      where: {
        ...(query.providerId ? { providerId: query.providerId } : {}),
        ...(query.status ? { status: query.status } : {}),
      },
      include: { provider: { select: { user: { select: { name: true, phone: true } } } } },
      orderBy: { createdAt: 'desc' },
      take: query.limit,
      skip: query.offset,
    });
    return rows.map(toTopUpRequestEntity);
  }

  async reviewTopUp(id: string, dto: ReviewTopUpDto): Promise<TopUpRequestEntity> {
    return this.prisma.$transaction(async (tx) => {
      // Only a PENDING request can be decided, once.
      const decided = await tx.topUpRequest.updateMany({
        where: { id, status: 'PENDING' },
        data: {
          status: dto.decision,
          adminNote: dto.note ?? '',
          reviewedById: dto.adminId,
          reviewedAt: new Date(),
        },
      });
      const row = await tx.topUpRequest.findUnique({ where: { id } });
      if (!row) throw new NotFoundException('Top-up request not found.');
      if (decided.count !== 1) {
        throw new ConflictException({ message: `This top-up was already ${row.status.toLowerCase()}.`, code: 'TOPUP_ALREADY_REVIEWED' });
      }
      if (dto.decision === 'APPROVED') {
        await this.ensureWallet(tx, row.providerId);
        await this.credit(tx, row.providerId, row.coins, 'TOPUP', {
          topUpId: row.id,
          note: `${row.method} ${row.reference} · PKR ${row.amountPkr}`,
          createdById: dto.adminId,
        });
      }
      return toTopUpRequestEntity(row);
    });
  }

  /** Admin correction (+/-). Never takes a balance below zero. */
  async adjust(providerId: string, dto: AdjustCoinsDto): Promise<ProviderTokenWalletEntity> {
    return this.prisma.$transaction(async (tx) => {
      await this.ensureWallet(tx, providerId);
      const refs = { note: dto.note, createdById: dto.adminId };
      if (dto.delta > 0) await this.credit(tx, providerId, dto.delta, 'ADMIN_ADJUSTMENT', refs);
      else await this.charge(tx, providerId, -dto.delta, 'ADMIN_ADJUSTMENT', refs);
      return toProviderTokenWalletEntity(await tx.providerTokenWallet.findUniqueOrThrow({ where: { providerId } }));
    });
  }

  private async ensureWallet(tx: Tx, providerId: string) {
    const provider = await tx.provider.findUnique({ where: { id: providerId }, select: { id: true } });
    if (!provider) throw new NotFoundException('Provider not found.');
    await this.createForProvider(providerId, tx);
  }
}
