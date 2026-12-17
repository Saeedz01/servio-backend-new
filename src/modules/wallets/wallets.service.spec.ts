import { NotFoundException } from '@nestjs/common';
import { WalletsService } from './wallets.service.js';
import type { PrismaService } from '../../prisma/prisma.service.js';
import { MONTHLY_PROVIDER_COINS } from './entities/provider-token-wallet.entity.js';

function makePrismaMock() {
  return {
    provider: { findUnique: vi.fn() },
    providerTokenWallet: {
      findUnique: vi.fn(),
      create: vi.fn(),
      update: vi.fn(),
      updateMany: vi.fn(),
      findMany: vi.fn(),
    },
    booking: { findMany: vi.fn() },
    contactReveal: { findMany: vi.fn() },
  };
}

const provider = { id: 'provider-1', userId: 'user-1' };

function walletRow(overrides: Record<string, unknown> = {}) {
  const now = new Date();
  return {
    id: 'wallet-1',
    providerId: 'provider-1',
    balance: MONTHLY_PROVIDER_COINS,
    createdAt: now,
    updatedAt: now,
    ...overrides,
  };
}

describe('WalletsService', () => {
  it('createForProvider: rejects unknown providers', async () => {
    const prisma = makePrismaMock();
    prisma.provider.findUnique.mockResolvedValue(null);
    const service = new WalletsService(prisma as unknown as PrismaService);

    await expect(service.createForProvider('missing')).rejects.toBeInstanceOf(NotFoundException);
  });

  it('createForProvider: creates a wallet at 40 coins', async () => {
    const prisma = makePrismaMock();
    prisma.provider.findUnique.mockResolvedValue(provider);
    prisma.providerTokenWallet.findUnique.mockResolvedValue(null);
    prisma.providerTokenWallet.create.mockResolvedValue(walletRow());
    const service = new WalletsService(prisma as unknown as PrismaService);

    const created = await service.createForProvider('provider-1');

    expect(created.balance).toBe(40);
    expect(prisma.providerTokenWallet.create).toHaveBeenCalledWith({
      data: { providerId: 'provider-1', balance: 40 },
    });
  });

  it('getOrEnsureForProvider: refills to 40 when updatedAt is a prior month', async () => {
    const prisma = makePrismaMock();
    prisma.provider.findUnique.mockResolvedValue(provider);
    const lastMonth = new Date();
    lastMonth.setUTCMonth(lastMonth.getUTCMonth() - 1);
    prisma.providerTokenWallet.findUnique.mockResolvedValue(walletRow({ balance: 12, updatedAt: lastMonth }));
    prisma.providerTokenWallet.update.mockResolvedValue(walletRow({ balance: 40 }));
    const service = new WalletsService(prisma as unknown as PrismaService);

    const wallet = await service.getOrEnsureForProvider('provider-1');

    expect(wallet.balance).toBe(40);
    expect(prisma.providerTokenWallet.update).toHaveBeenCalledWith({
      where: { id: 'wallet-1' },
      data: { balance: 40 },
    });
  });

  it('refillAllMonthly: sets every wallet to 40', async () => {
    const prisma = makePrismaMock();
    prisma.providerTokenWallet.updateMany.mockResolvedValue({ count: 3 });
    const service = new WalletsService(prisma as unknown as PrismaService);

    await expect(service.refillAllMonthly()).resolves.toEqual({ updated: 3 });
    expect(prisma.providerTokenWallet.updateMany).toHaveBeenCalledWith({
      data: { balance: 40 },
    });
  });

  it('spend: charges exactly 1 coin even when a larger amount is requested', async () => {
    const prisma = makePrismaMock();
    prisma.provider.findUnique.mockResolvedValue(provider);
    prisma.providerTokenWallet.findUnique
      .mockResolvedValueOnce(walletRow({ balance: 40 }))
      .mockResolvedValueOnce(walletRow({ balance: 39 }));
    prisma.providerTokenWallet.updateMany.mockResolvedValue({ count: 1 });
    const service = new WalletsService(prisma as unknown as PrismaService);

    // A stale client/settings value of 5 or 10 must never be charged.
    const next = await service.spend('provider-1', 10);

    expect(next.balance).toBe(39);
    expect(prisma.providerTokenWallet.updateMany).toHaveBeenCalledWith({
      where: { providerId: 'provider-1', balance: { gte: 1 } },
      data: { balance: { decrement: 1 } },
    });
    expect(prisma.providerTokenWallet.update).not.toHaveBeenCalled();
  });

  it('spend: with no amount, deducts exactly 1 coin, the unlock cost', async () => {
    const prisma = makePrismaMock();
    prisma.provider.findUnique.mockResolvedValue(provider);
    prisma.providerTokenWallet.findUnique
      .mockResolvedValueOnce(walletRow({ balance: 40 }))
      .mockResolvedValueOnce(walletRow({ balance: 39 }));
    prisma.providerTokenWallet.updateMany.mockResolvedValue({ count: 1 });
    const service = new WalletsService(prisma as unknown as PrismaService);

    const next = await service.spend('provider-1');

    expect(next.balance).toBe(39);
  });

  it('spend: an empty wallet is refused and nothing is deducted', async () => {
    const prisma = makePrismaMock();
    prisma.provider.findUnique.mockResolvedValue(provider);
    prisma.providerTokenWallet.findUnique.mockResolvedValue(walletRow({ balance: 0 }));
    prisma.providerTokenWallet.updateMany.mockResolvedValue({ count: 0 });
    const service = new WalletsService(prisma as unknown as PrismaService);

    await expect(service.spend('provider-1', 5)).rejects.toThrow('Insufficient coins. Need 1, have 0.');
  });

  it('history: derives starter, booking unlocks and reveals/awards, newest first', async () => {
    const prisma = makePrismaMock();
    const created = new Date('2026-12-01T00:00:00Z');
    prisma.provider.findUnique.mockResolvedValue(provider);
    prisma.providerTokenWallet.findUnique.mockResolvedValue(
      walletRow({ balance: 34, createdAt: created, updatedAt: new Date() }),
    );
    // Two accepted bookings are only part of the story: reveals and
    // awards also spent coins (live QA: history summed to 38 vs 34).
    prisma.booking.findMany.mockResolvedValue([
      { id: 'b2', updatedAt: new Date('2026-12-17T00:00:00Z'), service: { title: 'Electrician' } },
      { id: 'b1', updatedAt: new Date('2026-12-15T00:00:00Z'), service: { title: 'Electrician' } },
    ]);
    prisma.contactReveal.findMany.mockResolvedValue([
      { id: 'r2', jobId: null, tokensCharged: 1, updatedAt: new Date('2026-12-16T00:00:00Z'), job: null, seeker: { name: 'Ayesha' } },
      { id: 'r1', jobId: 'job-1', tokensCharged: 1, updatedAt: new Date('2026-12-14T00:00:00Z'), job: { title: 'Fan lagwana' }, seeker: { name: 'Ayesha' } },
      { id: 'r0', jobId: 'job-0', tokensCharged: 1, updatedAt: new Date('2026-12-13T00:00:00Z'), job: { title: 'Switch' }, seeker: { name: 'Bilal' } },
      { id: 'r9', jobId: 'job-9', tokensCharged: 1, updatedAt: new Date('2026-12-12T00:00:00Z'), job: { title: 'Wiring' }, seeker: { name: 'Sara' } },
    ]);
    const service = new WalletsService(prisma as unknown as PrismaService);

    const history = await service.historyForProvider('provider-1');

    expect(history.balance).toBe(34);
    expect(history.entries.map((e) => [e.kind, e.amount])).toEqual([
      ['booking_unlock', -1],
      ['job_award', -1],
      ['booking_unlock', -1],
      ['contact_reveal', -1],
      ['contact_reveal', -1],
      ['contact_reveal', -1],
      ['starter', 40],
    ]);
    expect(history.entries.reduce((sum, e) => sum + e.amount, 0)).toBe(34);
    expect(history.unrecordedDifference).toBe(0);
    expect(prisma.booking.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { contactUnlocked: true, service: { is: { providerId: 'provider-1' } } },
      }),
    );
  });

  it('history: unrecorded past movements surface as a difference, not silence', async () => {
    const prisma = makePrismaMock();
    prisma.provider.findUnique.mockResolvedValue(provider);
    prisma.providerTokenWallet.findUnique.mockResolvedValue(walletRow({ balance: 34 }));
    prisma.booking.findMany.mockResolvedValue([]);
    prisma.contactReveal.findMany.mockResolvedValue([]);
    const service = new WalletsService(prisma as unknown as PrismaService);

    const history = await service.historyForProvider('provider-1');

    // Starter +40 alone cannot explain 34: -6 left no record.
    expect(history.unrecordedDifference).toBe(-6);
  });
});
