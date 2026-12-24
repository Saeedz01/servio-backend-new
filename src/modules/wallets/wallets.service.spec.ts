import { BadRequestException, ConflictException, HttpStatus } from '@nestjs/common';
import { InsufficientCoinsException, WalletsService } from './wallets.service.js';
import type { PrismaService } from '../../prisma/prisma.service.js';
import type { SettingsService } from '../settings/settings.service.js';
import { DEFAULT_COIN_PACKS } from './pricing.js';

const PROVIDER = '11111111-1111-4111-8111-111111111111';
const ADMIN = '44444444-4444-4444-8444-444444444444';

// One mock serves as both the root client and the transaction
// client: $transaction(fn) just runs fn against it.
function makePrismaMock() {
  const prisma = {
    $queryRaw: vi.fn(),
    $transaction: vi.fn(),
    provider: { findUnique: vi.fn() },
    providerTokenWallet: {
      findUnique: vi.fn(),
      findUniqueOrThrow: vi.fn(),
      create: vi.fn(),
      findMany: vi.fn(),
    },
    coinTransaction: { create: vi.fn(), findMany: vi.fn() },
    bid: { updateMany: vi.fn(), aggregate: vi.fn().mockResolvedValue({ _sum: { feeCoins: null } }) },
    job: { findMany: vi.fn() },
    topUpRequest: {
      count: vi.fn(),
      create: vi.fn(),
      updateMany: vi.fn(),
      findUnique: vi.fn(),
      findMany: vi.fn(),
    },
  };
  prisma.$transaction.mockImplementation(async (fn: (tx: unknown) => unknown) => fn(prisma));
  return prisma;
}

function makeSettingsMock(overrides: Record<string, unknown> = {}) {
  return {
    getSettings: vi.fn().mockResolvedValue({ welcomeCoins: 100, coinPacks: DEFAULT_COIN_PACKS, ...overrides }),
  };
}

function walletRow(balance: number) {
  const now = new Date();
  return { id: 'wallet-1', providerId: PROVIDER, balance, createdAt: now, updatedAt: now };
}

function topUpRow(overrides: Record<string, unknown> = {}) {
  return {
    id: 'topup-1',
    providerId: PROVIDER,
    packId: 'popular',
    coins: 275,
    amountPkr: 699,
    method: 'JAZZCASH',
    reference: 'TID123456',
    status: 'PENDING',
    adminNote: '',
    reviewedAt: null,
    reviewedById: null,
    createdAt: new Date(),
    updatedAt: new Date(),
    ...overrides,
  };
}

function setup(settingsOverrides: Record<string, unknown> = {}) {
  const prisma = makePrismaMock();
  const settings = makeSettingsMock(settingsOverrides);
  const service = new WalletsService(prisma as unknown as PrismaService, settings as unknown as SettingsService);
  const tx = prisma as never;
  return { prisma, settings, service, tx };
}

describe('WalletsService', () => {
  it('charge: takes the coins and writes a ledger row with a negative delta and the new balance', async () => {
    const { prisma, service, tx } = setup();
    prisma.$queryRaw.mockResolvedValue([{ balance: 85 }]);

    const balance = await service.charge(tx, PROVIDER, 15, 'BID_FEE', { bidId: 'bid-1', jobId: 'job-1' });

    expect(balance).toBe(85);
    expect(prisma.coinTransaction.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        providerId: PROVIDER,
        type: 'BID_FEE',
        delta: -15,
        balanceAfter: 85,
        bidId: 'bid-1',
        jobId: 'job-1',
      }),
    });
    // The conditional update guards against overdraw.
    const sql = (prisma.$queryRaw.mock.calls[0][0] as string[]).join('?');
    expect(sql).toContain('"balance" >= ');
  });

  it('charge: too few coins is a 402 INSUFFICIENT_COINS and nothing is recorded', async () => {
    const { prisma, service, tx } = setup();
    prisma.$queryRaw.mockResolvedValue([]);
    prisma.providerTokenWallet.findUnique.mockResolvedValue(walletRow(4));

    const error = await service.charge(tx, PROVIDER, 15, 'LEAD_FEE', { bookingId: 'b-1' }).catch((e) => e);

    expect(error).toBeInstanceOf(InsufficientCoinsException);
    expect(error.getStatus()).toBe(HttpStatus.PAYMENT_REQUIRED);
    expect(error.getResponse()).toMatchObject({ code: 'INSUFFICIENT_COINS', needed: 15, balance: 4 });
    expect(prisma.coinTransaction.create).not.toHaveBeenCalled();
  });

  it('charge/credit: reject non-positive or fractional amounts', async () => {
    const { prisma, service, tx } = setup();

    await expect(service.charge(tx, PROVIDER, 0, 'BID_FEE')).rejects.toBeInstanceOf(BadRequestException);
    await expect(service.credit(tx, PROVIDER, 1.5, 'TOPUP')).rejects.toBeInstanceOf(BadRequestException);
    expect(prisma.$queryRaw).not.toHaveBeenCalled();
  });

  it('credit: adds coins and writes a positive ledger row', async () => {
    const { prisma, service, tx } = setup();
    prisma.$queryRaw.mockResolvedValue([{ balance: 120 }]);

    const balance = await service.credit(tx, PROVIDER, 20, 'REFUND', { bidId: 'bid-1', note: 'Job cancelled' });

    expect(balance).toBe(120);
    expect(prisma.coinTransaction.create).toHaveBeenCalledWith({
      data: expect.objectContaining({ type: 'REFUND', delta: 20, balanceAfter: 120, bidId: 'bid-1', note: 'Job cancelled' }),
    });
  });

  it('releaseBidFee: releases the hold once; a second call returns 0 and credits nothing', async () => {
    const { prisma, service, tx } = setup();
    const bid = { id: 'bid-1', providerId: PROVIDER, jobId: 'job-1', feeCoins: 15 };
    prisma.$queryRaw.mockResolvedValue([{ balance: 100 }]);
    prisma.bid.updateMany.mockResolvedValueOnce({ count: 1 }).mockResolvedValueOnce({ count: 0 });

    await expect(service.releaseBidFee(tx, bid, 'Job cancelled')).resolves.toBe(15);
    await expect(service.releaseBidFee(tx, bid, 'Job cancelled')).resolves.toBe(0);

    expect(prisma.bid.updateMany).toHaveBeenCalledWith({
      where: { id: 'bid-1', feeRefundedAt: null, feeChargedAt: null },
      data: { feeRefundedAt: expect.any(Date) },
    });
    expect(prisma.$queryRaw).toHaveBeenCalledTimes(1);
    expect(prisma.coinTransaction.create).toHaveBeenCalledTimes(1);
    expect(prisma.coinTransaction.create).toHaveBeenCalledWith({
      data: expect.objectContaining({ type: 'HOLD_RELEASE', delta: 15, bidId: 'bid-1', jobId: 'job-1' }),
    });
  });

  it('releaseBidFee: a free bid releases nothing', async () => {
    const { prisma, service, tx } = setup();

    await expect(
      service.releaseBidFee(tx, { id: 'bid-1', providerId: PROVIDER, jobId: 'job-1', feeCoins: 0 }, 'x'),
    ).resolves.toBe(0);
    expect(prisma.bid.updateMany).not.toHaveBeenCalled();
  });

  it('captureBidHold: marks the hold charged and records a 0-coin HIRE_FEE row; a later release is a no-op', async () => {
    const { prisma, service, tx } = setup();
    const bid = { id: 'bid-1', providerId: PROVIDER, jobId: 'job-1', feeCoins: 15 };
    prisma.bid.updateMany.mockResolvedValueOnce({ count: 1 }).mockResolvedValueOnce({ count: 0 });
    prisma.providerTokenWallet.findUnique.mockResolvedValue(walletRow(85));

    await service.captureBidHold(tx, bid);

    expect(prisma.bid.updateMany).toHaveBeenCalledWith({
      where: { id: 'bid-1', feeRefundedAt: null, feeChargedAt: null },
      data: { feeChargedAt: expect.any(Date) },
    });
    expect(prisma.$queryRaw).not.toHaveBeenCalled();
    expect(prisma.coinTransaction.create).toHaveBeenCalledWith({
      data: expect.objectContaining({ type: 'HIRE_FEE', delta: 0, balanceAfter: 85, bidId: 'bid-1', jobId: 'job-1' }),
    });

    // The guard (feeChargedAt null) no longer matches: nothing is given back.
    await expect(service.releaseBidFee(tx, bid, 'Job cancelled')).resolves.toBe(0);
    expect(prisma.$queryRaw).not.toHaveBeenCalled();
    expect(prisma.coinTransaction.create).toHaveBeenCalledTimes(1);
  });

  it('captureBidHold: a hold already released is not captured', async () => {
    const { prisma, service, tx } = setup();
    prisma.bid.updateMany.mockResolvedValue({ count: 0 });

    await service.captureBidHold(tx, { id: 'bid-1', providerId: PROVIDER, jobId: 'job-1', feeCoins: 15 });

    expect(prisma.coinTransaction.create).not.toHaveBeenCalled();
  });

  it('heldCoins: sums the fees of pending, unsettled offers', async () => {
    const { prisma, service } = setup();
    prisma.bid.aggregate.mockResolvedValueOnce({ _sum: { feeCoins: 30 } }).mockResolvedValueOnce({ _sum: { feeCoins: null } });

    await expect(service.heldCoins(PROVIDER)).resolves.toBe(30);
    await expect(service.heldCoins(PROVIDER)).resolves.toBe(0);
    expect(prisma.bid.aggregate).toHaveBeenCalledWith({
      where: { providerId: PROVIDER, status: 'PENDING', feeRefundedAt: null, feeChargedAt: null },
      _sum: { feeCoins: true },
    });
  });

  it('createForProvider: creates a 0-balance wallet then credits the welcome bonus', async () => {
    const { prisma, service } = setup({ welcomeCoins: 100 });
    prisma.providerTokenWallet.findUnique.mockResolvedValue(null);
    prisma.$queryRaw.mockResolvedValue([{ balance: 100 }]);
    prisma.providerTokenWallet.findUniqueOrThrow.mockResolvedValue(walletRow(100));

    const wallet = await service.createForProvider(PROVIDER);

    expect(wallet.balance).toBe(100);
    expect(prisma.providerTokenWallet.create).toHaveBeenCalledWith({ data: { providerId: PROVIDER, balance: 0 } });
    expect(prisma.coinTransaction.create).toHaveBeenCalledWith({
      data: expect.objectContaining({ type: 'WELCOME_BONUS', delta: 100, balanceAfter: 100 }),
    });
  });

  it('createForProvider: is idempotent, and a 0 welcome bonus writes no ledger row', async () => {
    const { prisma, service } = setup({ welcomeCoins: 0 });
    prisma.providerTokenWallet.findUnique.mockResolvedValueOnce(walletRow(30));

    await expect(service.createForProvider(PROVIDER)).resolves.toMatchObject({ balance: 30 });
    expect(prisma.providerTokenWallet.create).not.toHaveBeenCalled();

    prisma.providerTokenWallet.findUnique.mockResolvedValueOnce(null);
    prisma.providerTokenWallet.findUniqueOrThrow.mockResolvedValue(walletRow(0));
    await expect(service.createForProvider(PROVIDER)).resolves.toMatchObject({ balance: 0 });
    expect(prisma.coinTransaction.create).not.toHaveBeenCalled();
  });

  it('historyForProvider: reads the coin ledger, newest first, with job titles and held coins', async () => {
    const { prisma, service } = setup();
    prisma.providerTokenWallet.findUnique.mockResolvedValue(walletRow(85));
    prisma.bid.aggregate.mockResolvedValue({ _sum: { feeCoins: 15 } });
    const base = { bookingId: null, topUpId: null, providerId: PROVIDER, createdById: null, note: '' };
    prisma.coinTransaction.findMany.mockResolvedValue([
      { ...base, id: 't2', type: 'BID_HOLD', delta: -15, balanceAfter: 85, jobId: 'job-1', bidId: 'bid-1', createdAt: new Date() },
      { ...base, id: 't1', type: 'WELCOME_BONUS', delta: 100, balanceAfter: 100, jobId: null, bidId: null, createdAt: new Date() },
    ]);
    prisma.job.findMany.mockResolvedValue([{ id: 'job-1', title: 'Fan lagwana' }]);

    const history = await service.historyForProvider(PROVIDER);

    expect(history.balance).toBe(85);
    expect(history.heldCoins).toBe(15);
    expect(history.entries.map((e) => [e.type, e.delta, e.jobTitle])).toEqual([
      ['BID_HOLD', -15, 'Fan lagwana'],
      ['WELCOME_BONUS', 100, undefined],
    ]);
    expect(prisma.coinTransaction.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { providerId: PROVIDER }, orderBy: [{ createdAt: 'desc' }, { id: 'desc' }] }),
    );
  });

  it('createTopUp: an unknown pack is a 400 and nothing is stored', async () => {
    const { prisma, service } = setup();

    await expect(
      service.createTopUp({ providerId: PROVIDER, packId: 'nope', method: 'JAZZCASH', reference: 'TID123456' }),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(prisma.topUpRequest.create).not.toHaveBeenCalled();
  });

  it('createTopUp: stores the pack coins plus bonus at the pack price', async () => {
    const { prisma, service } = setup();
    prisma.topUpRequest.count.mockResolvedValue(0);
    prisma.topUpRequest.create.mockImplementation(async ({ data }: { data: Record<string, unknown> }) => topUpRow(data));

    const created = await service.createTopUp({
      providerId: PROVIDER,
      packId: 'popular',
      method: 'JAZZCASH',
      reference: 'TID123456',
    });

    expect(created).toMatchObject({ packId: 'popular', coins: 275, amountPkr: 699, status: 'PENDING' });
  });

  it('reviewTopUp: approving credits the coins as TOPUP; a second review is a 409', async () => {
    const { prisma, service } = setup();
    prisma.topUpRequest.updateMany.mockResolvedValueOnce({ count: 1 }).mockResolvedValueOnce({ count: 0 });
    prisma.topUpRequest.findUnique
      .mockResolvedValueOnce(topUpRow({ status: 'APPROVED' }))
      .mockResolvedValueOnce(topUpRow({ status: 'APPROVED' }));
    prisma.provider.findUnique.mockResolvedValue({ id: PROVIDER });
    prisma.providerTokenWallet.findUnique.mockResolvedValue(walletRow(10));
    prisma.$queryRaw.mockResolvedValue([{ balance: 285 }]);

    const approved = await service.reviewTopUp('topup-1', { adminId: ADMIN, decision: 'APPROVED' });
    expect(approved.status).toBe('APPROVED');
    expect(prisma.topUpRequest.updateMany).toHaveBeenCalledWith({
      where: { id: 'topup-1', status: 'PENDING' },
      data: expect.objectContaining({ status: 'APPROVED', reviewedById: ADMIN }),
    });
    expect(prisma.coinTransaction.create).toHaveBeenCalledTimes(1);
    expect(prisma.coinTransaction.create).toHaveBeenCalledWith({
      data: expect.objectContaining({ type: 'TOPUP', delta: 275, topUpId: 'topup-1', createdById: ADMIN }),
    });

    const again = await service.reviewTopUp('topup-1', { adminId: ADMIN, decision: 'APPROVED' }).catch((e) => e);
    expect(again).toBeInstanceOf(ConflictException);
    expect(again.getResponse()).toMatchObject({ code: 'TOPUP_ALREADY_REVIEWED' });
    expect(prisma.coinTransaction.create).toHaveBeenCalledTimes(1);
  });

  it('reviewTopUp: rejecting credits nothing', async () => {
    const { prisma, service } = setup();
    prisma.topUpRequest.updateMany.mockResolvedValue({ count: 1 });
    prisma.topUpRequest.findUnique.mockResolvedValue(topUpRow({ status: 'REJECTED' }));

    await service.reviewTopUp('topup-1', { adminId: ADMIN, decision: 'REJECTED', note: 'No such TID' });

    expect(prisma.$queryRaw).not.toHaveBeenCalled();
    expect(prisma.coinTransaction.create).not.toHaveBeenCalled();
  });

  it('adjust: a negative delta goes through charge, so it cannot overdraw', async () => {
    const { prisma, service } = setup();
    prisma.provider.findUnique.mockResolvedValue({ id: PROVIDER });
    prisma.providerTokenWallet.findUnique.mockResolvedValue(walletRow(5));
    prisma.$queryRaw.mockResolvedValue([]);
    const charge = vi.spyOn(service, 'charge');

    await expect(
      service.adjust(PROVIDER, { adminId: ADMIN, delta: -10, note: 'Fraud correction' }),
    ).rejects.toBeInstanceOf(InsufficientCoinsException);
    expect(charge).toHaveBeenCalledWith(prisma, PROVIDER, 10, 'ADMIN_ADJUSTMENT', {
      note: 'Fraud correction',
      createdById: ADMIN,
    });
    expect(prisma.coinTransaction.create).not.toHaveBeenCalled();
  });

  it('adjust: a positive delta credits ADMIN_ADJUSTMENT', async () => {
    const { prisma, service } = setup();
    prisma.provider.findUnique.mockResolvedValue({ id: PROVIDER });
    prisma.providerTokenWallet.findUnique.mockResolvedValue(walletRow(5));
    prisma.$queryRaw.mockResolvedValue([{ balance: 15 }]);
    prisma.providerTokenWallet.findUniqueOrThrow.mockResolvedValue(walletRow(15));

    const wallet = await service.adjust(PROVIDER, { adminId: ADMIN, delta: 10, note: 'Goodwill' });

    expect(wallet.balance).toBe(15);
    expect(prisma.coinTransaction.create).toHaveBeenCalledWith({
      data: expect.objectContaining({ type: 'ADMIN_ADJUSTMENT', delta: 10, balanceAfter: 15 }),
    });
  });
});
