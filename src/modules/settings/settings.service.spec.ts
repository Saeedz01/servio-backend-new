import { BadRequestException, ForbiddenException } from '@nestjs/common';
import { SettingsService } from './settings.service.js';
import { updateSettingsSchema } from './dto/update-settings.dto.js';
import { getSettingsSchema } from './dto/get-settings.dto.js';
import type { PrismaService } from '../../prisma/prisma.service.js';
import { DEFAULT_COIN_PACKS, DEFAULT_LEAD_FEE_TIERS } from '../wallets/pricing.js';

// A fake PrismaService: every database method is a vi.fn() the test
// controls. No real database is touched.
function makePrismaMock() {
  return {
    user: { findUnique: vi.fn() },
    platformSettings: { findUnique: vi.fn(), upsert: vi.fn(), update: vi.fn() },
  };
}

const ADMIN_ID = '44444444-4444-4444-8444-444444444444';

function adminRow() {
  return { id: ADMIN_ID, role: { role: 'admin' } };
}

function settingsRow(overrides: Record<string, unknown> = {}) {
  return {
    id: 'settings-1',
    key: 'platform',
    suspensionDurationDays: 7,
    contactVisibilityDays: 30,
    maxPrimarySubcategories: 10,
    maxSecondarySubcategories: 5,
    updatedBy: ADMIN_ID,
    createdAt: new Date('2026-12-01T00:00:00.000Z'),
    updatedAt: new Date('2026-12-01T00:00:00.000Z'),
    ...overrides,
  };
}

describe('SettingsService', () => {
  it('getSettings: returns the stored row, and defaults without creating a row when none exists', async () => {
    const prisma = makePrismaMock();
    prisma.platformSettings.findUnique.mockResolvedValue(settingsRow());
    const service = new SettingsService(prisma as unknown as PrismaService);

    const stored = await service.getSettings();
    expect(stored.suspensionDurationDays).toBe(7);
    expect(stored.contactVisibilityDays).toBe(30);
    expect(stored.maxPrimarySubcategories).toBe(10);
    expect(stored.maxSecondarySubcategories).toBe(5);
    expect(stored).not.toHaveProperty('contactUnlockTokenCost');
    expect(stored.updatedBy).toBe(ADMIN_ID);
    expect(prisma.platformSettings.findUnique).toHaveBeenCalledWith({
      where: { key: 'platform' },
    });

    prisma.platformSettings.findUnique.mockResolvedValue(null);
    const defaults = await service.getSettings();
    expect(defaults).toEqual({
      suspensionDurationDays: 7,
      contactVisibilityDays: 30,
      maxPrimarySubcategories: 10,
      maxSecondarySubcategories: 5,
      welcomeCoins: 100,
      maxBidsPerJob: 5,
      jobExpiryDays: 7,
      leadFeeTiers: DEFAULT_LEAD_FEE_TIERS,
      coinPacks: DEFAULT_COIN_PACKS,
      minLeadFeeCoins: 10,
      updatedAt: null,
      updatedBy: null,
    });
    // A read never writes: no row is auto-created.
    expect(prisma.platformSettings.upsert).not.toHaveBeenCalled();
  });

  it('getSettings: reads through a transaction client when one is passed', async () => {
    const prisma = makePrismaMock();
    const tx = makePrismaMock();
    tx.platformSettings.findUnique.mockResolvedValue(
      settingsRow({ suspensionDurationDays: 14, contactVisibilityDays: 45 }),
    );
    const service = new SettingsService(prisma as unknown as PrismaService);

    const settings = await service.getSettings(tx as unknown as never);

    expect(settings.suspensionDurationDays).toBe(14);
    expect(settings.contactVisibilityDays).toBe(45);
    expect(tx.platformSettings.findUnique).toHaveBeenCalledWith({
      where: { key: 'platform' },
    });
    expect(prisma.platformSettings.findUnique).not.toHaveBeenCalled();
  });

  it('getForAdmin: requires an admin, and returns defaults for a missing row', async () => {
    const prisma = makePrismaMock();
    prisma.user.findUnique.mockResolvedValue({ id: 'user-1', role: { role: 'seeker' } });
    prisma.platformSettings.findUnique.mockResolvedValue(null);
    const service = new SettingsService(prisma as unknown as PrismaService);

    await expect(service.getForAdmin({ adminId: ADMIN_ID })).rejects.toBeInstanceOf(
      ForbiddenException,
    );

    prisma.user.findUnique.mockResolvedValue(adminRow());
    const defaults = await service.getForAdmin({ adminId: ADMIN_ID });
    expect(defaults.suspensionDurationDays).toBe(7);
    expect(defaults.contactVisibilityDays).toBe(30);
    expect(defaults.maxPrimarySubcategories).toBe(10);
    expect(defaults.maxSecondarySubcategories).toBe(5);
    expect(defaults.updatedAt).toBeNull();
    expect(defaults.updatedBy).toBeNull();

    prisma.user.findUnique.mockResolvedValue(null);
    await expect(service.getForAdmin({ adminId: ADMIN_ID })).rejects.toBeInstanceOf(
      ForbiddenException,
    );
  });

  it('updateSettings: updates only the keys present, leaving the other untouched', async () => {
    const prisma = makePrismaMock();
    prisma.user.findUnique.mockResolvedValue(adminRow());
    prisma.platformSettings.upsert.mockImplementation(
      async ({ update }: { update: Record<string, unknown> }) =>
        settingsRow({ ...update, updatedAt: new Date() }),
    );
    const service = new SettingsService(prisma as unknown as PrismaService);

    const updated = await service.updateSettings({
      adminId: ADMIN_ID,
      suspensionDurationDays: 14,
    });

    expect(updated.suspensionDurationDays).toBe(14);
    expect(updated.contactVisibilityDays).toBe(30);
    expect(updated.maxPrimarySubcategories).toBe(10);
    expect(updated.maxSecondarySubcategories).toBe(5);
    expect(prisma.platformSettings.upsert).toHaveBeenCalledWith({
      where: { key: 'platform' },
      update: { suspensionDurationDays: 14, updatedBy: ADMIN_ID },
      create: {
        key: 'platform',
        suspensionDurationDays: 14,
        contactVisibilityDays: 30,
        maxPrimarySubcategories: 10,
        maxSecondarySubcategories: 5,
        updatedBy: ADMIN_ID,
      },
    });
  });

  it('updateSettings: updates only the limit keys present, leaving the durations untouched', async () => {
    const prisma = makePrismaMock();
    prisma.user.findUnique.mockResolvedValue(adminRow());
    prisma.platformSettings.upsert.mockImplementation(
      async ({ update }: { update: Record<string, unknown> }) =>
        settingsRow({ ...update, updatedAt: new Date() }),
    );
    const service = new SettingsService(prisma as unknown as PrismaService);

    const updated = await service.updateSettings({
      adminId: ADMIN_ID,
      maxPrimarySubcategories: 12,
    });

    expect(updated.maxPrimarySubcategories).toBe(12);
    expect(updated.maxSecondarySubcategories).toBe(5);
    expect(updated.suspensionDurationDays).toBe(7);
    expect(prisma.platformSettings.upsert).toHaveBeenCalledWith({
      where: { key: 'platform' },
      update: { maxPrimarySubcategories: 12, updatedBy: ADMIN_ID },
      create: {
        key: 'platform',
        suspensionDurationDays: 7,
        contactVisibilityDays: 30,
        maxPrimarySubcategories: 12,
        maxSecondarySubcategories: 5,
        updatedBy: ADMIN_ID,
      },
    });
  });

  it('updateSettings: any positive safe integer is accepted, with no upper cap', async () => {
    const prisma = makePrismaMock();
    prisma.user.findUnique.mockResolvedValue(adminRow());
    prisma.platformSettings.upsert.mockImplementation(
      async ({ update }: { update: Record<string, unknown> }) => settingsRow(update),
    );
    const service = new SettingsService(prisma as unknown as PrismaService);

    const updated = await service.updateSettings({
      adminId: ADMIN_ID,
      suspensionDurationDays: 1,
      contactVisibilityDays: Number.MAX_SAFE_INTEGER,
    });

    expect(updated.suspensionDurationDays).toBe(1);
    expect(updated.contactVisibilityDays).toBe(Number.MAX_SAFE_INTEGER);
  });

  it('updateSettings: rejects every invalid duration class, and a body with neither key', async () => {
    const prisma = makePrismaMock();
    prisma.user.findUnique.mockResolvedValue(adminRow());
    const service = new SettingsService(prisma as unknown as PrismaService);
    const invalid: unknown[] = [
      0,
      -1,
      -30,
      1.5,
      Number.NaN,
      Number.POSITIVE_INFINITY,
      Number.MAX_SAFE_INTEGER + 1,
      '30',
      '',
      null,
      true,
      {},
    ];

    for (const value of invalid) {
      await expect(
        service.updateSettings({
          adminId: ADMIN_ID,
          suspensionDurationDays: value as number,
        }),
      ).rejects.toBeInstanceOf(BadRequestException);
      await expect(
        service.updateSettings({
          adminId: ADMIN_ID,
          contactVisibilityDays: value as number,
        }),
      ).rejects.toBeInstanceOf(BadRequestException);
    }
    await expect(service.updateSettings({ adminId: ADMIN_ID })).rejects.toBeInstanceOf(
      BadRequestException,
    );
    expect(prisma.platformSettings.upsert).not.toHaveBeenCalled();
  });

  it('updateSettings: rejects every invalid limit class, and accepts huge safe ints for limits', async () => {
    const prisma = makePrismaMock();
    prisma.user.findUnique.mockResolvedValue(adminRow());
    prisma.platformSettings.upsert.mockImplementation(
      async ({ update }: { update: Record<string, unknown> }) => settingsRow(update),
    );
    const service = new SettingsService(prisma as unknown as PrismaService);
    const invalid: unknown[] = [
      0,
      -1,
      1.5,
      Number.NaN,
      Number.POSITIVE_INFINITY,
      Number.MAX_SAFE_INTEGER + 1,
      '10',
      '',
      null,
      true,
      {},
    ];

    for (const value of invalid) {
      await expect(
        service.updateSettings({
          adminId: ADMIN_ID,
          maxPrimarySubcategories: value as number,
        }),
      ).rejects.toBeInstanceOf(BadRequestException);
      await expect(
        service.updateSettings({
          adminId: ADMIN_ID,
          maxSecondarySubcategories: value as number,
        }),
      ).rejects.toBeInstanceOf(BadRequestException);
    }
    expect(prisma.platformSettings.upsert).not.toHaveBeenCalled();

    // Each limit updates independently of the other.
    const updated = await service.updateSettings({
      adminId: ADMIN_ID,
      maxPrimarySubcategories: 1,
      maxSecondarySubcategories: Number.MAX_SAFE_INTEGER,
    });
    expect(updated.maxPrimarySubcategories).toBe(1);
    expect(updated.maxSecondarySubcategories).toBe(Number.MAX_SAFE_INTEGER);
  });

  it('updateSettings: a non-admin cannot change settings, and nothing is written', async () => {
    const prisma = makePrismaMock();
    prisma.user.findUnique.mockResolvedValue({ id: 'user-1', role: { role: 'seeker' } });
    const service = new SettingsService(prisma as unknown as PrismaService);

    await expect(
      service.updateSettings({ adminId: 'user-1', suspensionDurationDays: 14 }),
    ).rejects.toBeInstanceOf(ForbiddenException);
    expect(prisma.platformSettings.upsert).not.toHaveBeenCalled();
  });

  it('schemas: the Zod schemas reject invalid durations and empty bodies, and strip unknown keys', () => {
    expect(updateSettingsSchema.safeParse({ adminId: ADMIN_ID }).success).toBe(false);
    expect(
      updateSettingsSchema.safeParse({ adminId: ADMIN_ID, suspensionDurationDays: 0 }).success,
    ).toBe(false);
    expect(
      updateSettingsSchema.safeParse({ adminId: ADMIN_ID, suspensionDurationDays: -3 }).success,
    ).toBe(false);
    expect(
      updateSettingsSchema.safeParse({ adminId: ADMIN_ID, suspensionDurationDays: 2.5 }).success,
    ).toBe(false);
    expect(
      updateSettingsSchema.safeParse({ adminId: ADMIN_ID, suspensionDurationDays: '30' }).success,
    ).toBe(false);
    expect(
      updateSettingsSchema.safeParse({
        adminId: ADMIN_ID,
        suspensionDurationDays: Number.MAX_SAFE_INTEGER + 1,
      }).success,
    ).toBe(false);
    expect(updateSettingsSchema.safeParse({ adminId: 'not-a-uuid' }).success).toBe(false);
    // A body with only a limit key is valid: at least one of
    // the FOUR keys is enough.
    expect(
      updateSettingsSchema.safeParse({ adminId: ADMIN_ID, maxPrimarySubcategories: 12 })
        .success,
    ).toBe(true);
    expect(
      updateSettingsSchema.safeParse({ adminId: ADMIN_ID, maxPrimarySubcategories: 0 })
        .success,
    ).toBe(false);
    expect(
      updateSettingsSchema.safeParse({ adminId: ADMIN_ID, maxSecondarySubcategories: 2.5 })
        .success,
    ).toBe(false);
    expect(
      updateSettingsSchema.safeParse({ adminId: ADMIN_ID, maxSecondarySubcategories: '5' })
        .success,
    ).toBe(false);
    expect(
      updateSettingsSchema.safeParse({
        adminId: ADMIN_ID,
        maxPrimarySubcategories: Number.MAX_SAFE_INTEGER + 1,
      }).success,
    ).toBe(false);
    expect(
      updateSettingsSchema.safeParse({
        adminId: ADMIN_ID,
        maxSecondarySubcategories: Number.MAX_SAFE_INTEGER,
      }).success,
    ).toBe(true);
    // No strikeLimit key exists: it is stripped, not accepted.
    const parsed = updateSettingsSchema.safeParse({
      adminId: ADMIN_ID,
      suspensionDurationDays: 14,
      strikeLimit: 5,
    });
    expect(parsed.success).toBe(true);
    if (parsed.success) {
      expect(parsed.data).not.toHaveProperty('strikeLimit');
      expect(parsed.data.suspensionDurationDays).toBe(14);
    }
    expect(getSettingsSchema.safeParse({ adminId: 'not-a-uuid' }).success).toBe(false);
    expect(getSettingsSchema.safeParse({}).success).toBe(false);
  });

  it('contactUnlockTokenCost: no longer exists, and PATCH cannot set it', async () => {
    const prisma = makePrismaMock();
    prisma.user.findUnique.mockResolvedValue(adminRow());
    prisma.platformSettings.findUnique.mockResolvedValue(settingsRow());
    const service = new SettingsService(prisma as unknown as PrismaService);

    const settings = await service.getForAdmin({ adminId: ADMIN_ID });
    expect(settings).not.toHaveProperty('contactUnlockTokenCost');

    // A body carrying only the removed key is not a valid update.
    expect(
      updateSettingsSchema.safeParse({ adminId: ADMIN_ID, contactUnlockTokenCost: 10 }).success,
    ).toBe(false);
  });

  it('getSettings: stored economy values win, invalid stored JSON falls back to the defaults', async () => {
    const prisma = makePrismaMock();
    const tiers = [{ upToPkr: null, coins: 20 }];
    prisma.platformSettings.findUnique.mockResolvedValue(
      settingsRow({ welcomeCoins: 50, maxBidsPerJob: 3, jobExpiryDays: 14, leadFeeTiers: tiers, coinPacks: 'garbage' }),
    );
    const service = new SettingsService(prisma as unknown as PrismaService);

    const settings = await service.getSettings();

    expect(settings.welcomeCoins).toBe(50);
    expect(settings.maxBidsPerJob).toBe(3);
    expect(settings.jobExpiryDays).toBe(14);
    expect(settings.leadFeeTiers).toEqual(tiers);
    expect(settings.coinPacks).toEqual(DEFAULT_COIN_PACKS);
    expect(settings.minLeadFeeCoins).toBe(10);
  });

  it('updateSettings: accepts the coin-economy keys and stores them', async () => {
    const prisma = makePrismaMock();
    prisma.user.findUnique.mockResolvedValue(adminRow());
    prisma.platformSettings.upsert.mockImplementation(
      async ({ update }: { update: Record<string, unknown> }) => settingsRow({ ...update }),
    );
    const service = new SettingsService(prisma as unknown as PrismaService);
    const packs = [{ id: 'one', coins: 10, bonusCoins: 0, pricePkr: 50 }];

    const updated = await service.updateSettings({ adminId: ADMIN_ID, welcomeCoins: 0, maxBidsPerJob: 8, coinPacks: packs });

    expect(updated.welcomeCoins).toBe(0);
    expect(updated.maxBidsPerJob).toBe(8);
    expect(updated.coinPacks).toEqual(packs);
    const call = prisma.platformSettings.upsert.mock.calls[0][0];
    expect(call.update).toEqual({ welcomeCoins: 0, maxBidsPerJob: 8, coinPacks: packs, updatedBy: ADMIN_ID });
    expect(call.create).toMatchObject({ welcomeCoins: 0, maxBidsPerJob: 8, coinPacks: packs });

    expect(updateSettingsSchema.safeParse({ adminId: ADMIN_ID, jobExpiryDays: 7 }).success).toBe(true);
    expect(updateSettingsSchema.safeParse({ adminId: ADMIN_ID, maxBidsPerJob: 0 }).success).toBe(false);
    expect(updateSettingsSchema.safeParse({ adminId: ADMIN_ID, welcomeCoins: -1 }).success).toBe(false);
  });

  it('getEconomy: returns only the public coin subset', async () => {
    const prisma = makePrismaMock();
    prisma.platformSettings.findUnique.mockResolvedValue(null);
    const service = new SettingsService(prisma as unknown as PrismaService);

    const economy = await service.getEconomy();

    expect(economy).toEqual({
      welcomeCoins: 100,
      maxBidsPerJob: 5,
      jobExpiryDays: 7,
      leadFeeTiers: DEFAULT_LEAD_FEE_TIERS,
      coinPacks: DEFAULT_COIN_PACKS,
      minLeadFeeCoins: 10,
      coinPricePkrFrom: expect.any(Number),
    });
    expect(economy).not.toHaveProperty('suspensionDurationDays');
    expect(economy).not.toHaveProperty('updatedBy');
  });
});
