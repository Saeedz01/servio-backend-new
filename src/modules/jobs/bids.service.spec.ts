import { ConflictException, ForbiddenException, HttpException, NotFoundException } from '@nestjs/common';
import { BidsService } from './bids.service.js';
import type { ServioGateway } from '../../realtime/servio.gateway.js';
import type { PrismaService } from '../../prisma/prisma.service.js';
import type { WalletsService } from '../wallets/wallets.service.js';
import { InsufficientCoinsException } from '../wallets/wallets.service.js';
import type { AuthUser } from '../../common/auth/auth-user.js';
import { listBidsSchema } from './dto/list-bids.dto.js';

// Mocked Prisma (no database). $transaction runs the callback against
// the same mock. With no platformSettings row, maxBidsPerJob is 5.
function makePrismaMock() {
  const prisma = {
    provider: {
      findUnique: vi.fn().mockResolvedValue({ id: 'provider-1', user: { id: 'user-p', status: 'ACTIVE' } }),
      findUniqueOrThrow: vi.fn().mockResolvedValue({ userId: 'user-p' }),
    },
    providerService: { findMany: vi.fn().mockResolvedValue([{ categoryId: 'cat-1' }]) },
    providerArea: { findMany: vi.fn().mockResolvedValue([]) },
    service: { findMany: vi.fn().mockResolvedValue([]) },
    job: { findUnique: vi.fn().mockResolvedValue(jobRow()) },
    serviceSubcategory: { findMany: vi.fn().mockResolvedValue([]) },
    providerTokenWallet: { findUnique: vi.fn() },
    platformSettings: { findUnique: vi.fn().mockResolvedValue(null) },
    review: { groupBy: vi.fn().mockResolvedValue([]) },
    bid: {
      groupBy: vi.fn().mockResolvedValue([]),
      create: vi.fn().mockImplementation(async ({ data }: { data: Record<string, unknown> }) => bidRow(data)),
      count: vi.fn().mockResolvedValue(0),
      findMany: vi.fn().mockResolvedValue([]),
      findUnique: vi.fn().mockResolvedValue(null),
      findUniqueOrThrow: vi.fn(),
      update: vi.fn(),
      updateMany: vi.fn().mockResolvedValue({ count: 1 }),
    },
    // Contact guard (real ContactGuardService over this mock).
    user: { findUnique: vi.fn().mockResolvedValue({ chatPausedUntil: null }), update: vi.fn() },
    contactViolation: { findMany: vi.fn().mockResolvedValue([]), create: vi.fn() },
    contactReveal: { findMany: vi.fn().mockResolvedValue([]) },
    $queryRaw: vi.fn().mockResolvedValue([]),
    $transaction: vi.fn(),
  };
  prisma.$transaction.mockImplementation(async (arg: unknown) =>
    typeof arg === 'function' ? (arg as (tx: unknown) => unknown)(prisma) : Promise.all(arg as unknown[]),
  );
  return prisma;
}

function setup() {
  const prisma = makePrismaMock();
  const gateway = { emitBidPlaced: vi.fn(), emitBidUpdated: vi.fn() };
  const wallets = { charge: vi.fn().mockResolvedValue(85), releaseBidFee: vi.fn().mockResolvedValue(15) };
  const service = new BidsService(
    prisma as unknown as PrismaService,
    gateway as unknown as ServioGateway,
    undefined,
    wallets as unknown as WalletsService,
  );
  return { prisma, gateway, wallets, service };
}

function jobRow(overrides: Record<string, unknown> = {}) {
  return {
    id: 'job-1',
    seekerId: 'seeker-1',
    categoryId: 'cat-1',
    status: 'PENDING',
    leadFeeCoins: 15,
    expiresAt: new Date(Date.now() + 86_400_000),
    ...overrides,
  };
}

function bidRow(overrides: Record<string, unknown> = {}) {
  return {
    id: 'bid-1',
    providerId: 'provider-1',
    jobId: 'job-1',
    price: 1500,
    note: 'Can come tomorrow.',
    visitFee: 200,
    status: 'PENDING',
    feeCoins: 15,
    feeRefundedAt: null,
    feeChargedAt: null,
    contactSharedAt: null,
    createdAt: new Date(),
    updatedAt: new Date(),
    job: { seekerId: 'seeker-1' },
    provider: {
      id: 'provider-1',
      userId: 'user-p',
      profilePic: '',
      about: 'Fan wiring',
      priceMin: 1500,
      priceMax: 3000,
      lat: 30.66,
      lng: 73.65,
      locationName: 'Basirpur',
      user: { name: 'Rafiq Ahmed', phone: '0311-2222222' },
      providerServices: [
        {
          categoryId: 'cat-1',
          isPrimary: true,
          experience: 5,
          subcategoryIds: [],
          category: { id: 'cat-1', name: 'Electrician' },
        },
      ],
    },
    ...overrides,
  };
}

function actor(overrides: Partial<AuthUser> = {}): AuthUser {
  return { id: 'seeker-1', role: 'seeker', providerId: null, name: 'Ayesha', phone: '0300-1111111', status: 'ACTIVE', ...overrides };
}
const seeker = actor();
const otherSeeker = actor({ id: 'seeker-2' });
const provider = actor({ id: 'user-p', role: 'provider', providerId: 'provider-1', name: 'Rafiq' });
const otherProvider = actor({ id: 'user-q', role: 'provider', providerId: 'provider-2' });

const dto = { providerId: 'provider-1', jobId: 'job-1', price: 1200 };

async function codeOf(promise: Promise<unknown>) {
  const error = await promise.catch((e: unknown) => e);
  expect(error).toBeInstanceOf(HttpException);
  const body = (error as HttpException).getResponse() as { code?: string };
  return { status: (error as HttpException).getStatus(), code: body.code };
}

describe('BidsService', () => {
  describe('create', () => {
    it('holds the job bid fee inside the locked transaction and returns the new balance', async () => {
      const { prisma, gateway, wallets, service } = setup();

      const created = await service.create({ ...dto, note: 'Can come tomorrow at 5' });

      expect(prisma.$queryRaw).toHaveBeenCalledTimes(1); // FOR UPDATE row lock on the job
      const data = prisma.bid.create.mock.calls[0][0].data;
      expect(data.feeCoins).toBe(15);
      expect(data.note).toBe('Can come tomorrow at 5');
      expect(wallets.charge).toHaveBeenCalledWith(prisma, 'provider-1', 15, 'BID_HOLD', expect.objectContaining({ bidId: 'bid-1', jobId: 'job-1' }));
      expect(created.walletBalance).toBe(85);
      expect(created.status).toBe('PENDING');
      expect(created.price).toBe(1200);
      expect(created.provider.name).toBe('Rafiq Ahmed');
      expect(created).not.toHaveProperty('providerPhone');
      expect(gateway.emitBidPlaced).toHaveBeenCalledWith('seeker-1', expect.objectContaining({ id: 'bid-1', jobId: 'job-1' }));
    });

    it('a note with contact details is blocked (422), recorded, and no offer is made or charged', async () => {
      const { prisma, gateway, wallets, service } = setup();

      expect(await codeOf(service.create({ ...dto, note: 'Call me on 0300-7654321' }))).toEqual({
        status: 422,
        code: 'CONTACT_BLOCKED',
      });
      expect(prisma.contactViolation.create).toHaveBeenCalledWith({
        data: expect.objectContaining({ userId: 'user-p', context: 'offer', action: 'WARNED' }),
      });
      expect(prisma.bid.create).not.toHaveBeenCalled();
      expect(wallets.charge).not.toHaveBeenCalled();
      expect(gateway.emitBidPlaced).not.toHaveBeenCalled();
    });

    it('a job farther than the provider travels is refused (403 OUT_OF_AREA) and nothing is charged', async () => {
      const { prisma, wallets, service } = setup();
      // Provider in Lahore with a 5 km radius; the job is ~25 km away.
      prisma.provider.findUnique.mockResolvedValueOnce({ id: 'provider-1', lat: 31.3, lng: 74.35, travelRadiusKm: 5, user: { id: 'user-p', status: 'ACTIVE' } });
      prisma.job.findUnique.mockResolvedValueOnce(jobRow({ latitude: 31.52, longitude: 74.35 }));

      expect(await codeOf(service.create(dto))).toEqual({ status: 403, code: 'OUT_OF_AREA' });
      expect(prisma.bid.create).not.toHaveBeenCalled();
      expect(wallets.charge).not.toHaveBeenCalled();
    });

    it('a job in another city the provider added as a work area is allowed', async () => {
      const { prisma, wallets, service } = setup();
      // Home far away with 5 km; a 15 km work area right by the job.
      prisma.provider.findUnique.mockResolvedValueOnce({ id: 'provider-1', lat: 30.8, lng: 73.45, travelRadiusKm: 5, user: { id: 'user-p', status: 'ACTIVE' } });
      prisma.providerArea.findMany.mockResolvedValueOnce([{ name: 'Lahore', lat: 31.5, lng: 74.35, radiusKm: 15 }]);
      prisma.job.findUnique.mockResolvedValueOnce(jobRow({ latitude: 31.52, longitude: 74.35 }));

      await service.create(dto);
      expect(prisma.bid.create).toHaveBeenCalled();
      expect(wallets.charge).toHaveBeenCalled();
    });

    it('a provider whose chat is paused cannot make offers (403 CHAT_PAUSED)', async () => {
      const { prisma, service } = setup();
      prisma.user.findUnique.mockResolvedValueOnce({ chatPausedUntil: new Date(Date.now() + 3_600_000) });

      expect(await codeOf(service.create(dto))).toEqual({ status: 403, code: 'CHAT_PAUSED' });
      expect(prisma.bid.create).not.toHaveBeenCalled();
    });

    it('rejects an unknown provider, an inactive provider and an unknown job', async () => {
      const { prisma, service } = setup();
      prisma.provider.findUnique.mockResolvedValueOnce(null);
      await expect(service.create(dto)).rejects.toBeInstanceOf(NotFoundException);

      prisma.provider.findUnique.mockResolvedValueOnce({ id: 'provider-1', user: { id: 'user-p', status: 'SUSPENDED' } });
      await expect(service.create(dto)).rejects.toBeInstanceOf(ForbiddenException);

      prisma.job.findUnique.mockResolvedValueOnce(null);
      await expect(service.create(dto)).rejects.toBeInstanceOf(NotFoundException);
      expect(prisma.bid.create).not.toHaveBeenCalled();
    });

    it('rejects a closed or expired job with 409 JOB_CLOSED', async () => {
      const { prisma, service } = setup();
      prisma.job.findUnique.mockResolvedValueOnce(jobRow({ status: 'AWARDED' }));
      expect(await codeOf(service.create(dto))).toEqual({ status: 409, code: 'JOB_CLOSED' });

      prisma.job.findUnique.mockResolvedValueOnce(jobRow({ expiresAt: new Date(Date.now() - 1000) }));
      expect(await codeOf(service.create(dto))).toEqual({ status: 409, code: 'JOB_CLOSED' });
      expect(prisma.bid.create).not.toHaveBeenCalled();
    });

    it('rejects bidding on your own job (403) and on a category you do not offer (403 CATEGORY_NOT_OFFERED)', async () => {
      const { prisma, service } = setup();
      prisma.job.findUnique.mockResolvedValueOnce(jobRow({ seekerId: 'user-p' }));
      await expect(service.create(dto)).rejects.toBeInstanceOf(ForbiddenException);

      prisma.job.findUnique.mockResolvedValueOnce(jobRow({ categoryId: 'cat-2' }));
      expect(await codeOf(service.create(dto))).toEqual({ status: 403, code: 'CATEGORY_NOT_OFFERED' });
      expect(prisma.bid.create).not.toHaveBeenCalled();
    });

    it('falls back to the provider legacy services when there are no profile rows', async () => {
      const { prisma, service } = setup();
      prisma.providerService.findMany.mockResolvedValue([]);
      prisma.service.findMany.mockResolvedValue([{ categoryId: 'cat-1' }]);
      await expect(service.create(dto)).resolves.toMatchObject({ id: 'bid-1' });
    });

    it('rejects a second bid from the same provider with 409 ALREADY_BID', async () => {
      const { prisma, wallets, service } = setup();
      prisma.bid.findUnique.mockResolvedValueOnce(bidRow());
      expect(await codeOf(service.create(dto))).toEqual({ status: 409, code: 'ALREADY_BID' });
      expect(prisma.bid.create).not.toHaveBeenCalled();
      expect(wallets.charge).not.toHaveBeenCalled();
    });

    it('enforces maxBidsPerJob over live (PENDING + ACCEPTED) bids with 409 BID_CAP_REACHED', async () => {
      const { prisma, wallets, service } = setup();
      prisma.bid.count.mockResolvedValueOnce(5);
      expect(await codeOf(service.create(dto))).toEqual({ status: 409, code: 'BID_CAP_REACHED' });
      expect(prisma.bid.count).toHaveBeenCalledWith({ where: { jobId: 'job-1', status: { in: ['PENDING', 'ACCEPTED'] } } });
      expect(prisma.bid.create).not.toHaveBeenCalled();
      expect(wallets.charge).not.toHaveBeenCalled();

      prisma.bid.count.mockResolvedValueOnce(4);
      await expect(service.create(dto)).resolves.toMatchObject({ id: 'bid-1' });
    });

    it('insufficient coins propagates the 402 and emits nothing', async () => {
      const { gateway, wallets, service } = setup();
      wallets.charge.mockRejectedValueOnce(new InsufficientCoinsException(15, 3));
      expect(await codeOf(service.create(dto))).toEqual({ status: 402, code: 'INSUFFICIENT_COINS' });
      expect(gateway.emitBidPlaced).not.toHaveBeenCalled();
    });

    it('a job stored with no fee still holds the minimum (no free offers)', async () => {
      const { prisma, wallets, service } = setup();
      prisma.job.findUnique.mockResolvedValueOnce(jobRow({ leadFeeCoins: 0 }));
      await service.create(dto);
      expect(wallets.charge).toHaveBeenCalledWith(expect.anything(), 'provider-1', 10, 'BID_HOLD', expect.anything());
      expect(prisma.bid.create).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ feeCoins: 10 }) }));
    });
  });

  describe('findAll / findOne scoping', () => {
    it('a provider only lists their own bids; a seeker only bids on their own jobs', async () => {
      const { prisma, service } = setup();
      await service.findAll(listBidsSchema.parse({ providerId: '22222222-2222-4222-8222-222222222222' }), provider);
      expect(prisma.bid.findMany.mock.calls[0][0].where).toEqual({ providerId: 'provider-1' });

      await service.findAll(listBidsSchema.parse({ jobId: '11111111-1111-4111-8111-111111111111' }), seeker);
      expect(prisma.bid.findMany.mock.calls[1][0].where).toEqual({
        jobId: '11111111-1111-4111-8111-111111111111',
        job: { seekerId: 'seeker-1' },
      });
    });

    it('the provider phone is shown only to the seeker, only after hire, and only while the reveal is active', async () => {
      const { prisma, service } = setup();
      prisma.bid.findMany.mockResolvedValue([
        bidRow({ id: 'locked' }),
        // An old "shared" marker no longer unlocks anything: numbers only after hire.
        bidRow({ id: 'shared', contactSharedAt: new Date() }),
        bidRow({ id: 'hired', status: 'ACCEPTED' }),
        bidRow({ id: 'hired-expired', status: 'ACCEPTED', providerId: 'provider-2' }),
      ]);
      prisma.contactReveal.findMany.mockResolvedValue([
        { seekerId: 'seeker-1', providerId: 'provider-1', expiresAt: new Date(Date.now() + 86_400_000) },
        { seekerId: 'seeker-1', providerId: 'provider-2', expiresAt: new Date(Date.now() - 1000) },
      ]);

      const forSeeker = await service.findAll(listBidsSchema.parse({}), seeker);
      expect(forSeeker.map((b) => b.providerPhone)).toEqual([undefined, undefined, '0311-2222222', undefined]);
      expect(forSeeker.map((b) => b.contactUnlocked)).toEqual([false, false, true, false]);

      const forProvider = await service.findAll(listBidsSchema.parse({}), provider);
      expect(forProvider.every((b) => b.providerPhone === undefined)).toBe(true);
    });

    it('findOne hides a bid from anyone but its seeker, its provider or an admin', async () => {
      const { prisma, service } = setup();
      prisma.bid.findUnique.mockResolvedValue(bidRow({ status: 'ACCEPTED' }));
      prisma.contactReveal.findMany.mockResolvedValue([{ seekerId: 'seeker-1', providerId: 'provider-1', expiresAt: null }]);

      await expect(service.findOne('bid-1', otherSeeker)).rejects.toBeInstanceOf(NotFoundException);
      await expect(service.findOne('bid-1', otherProvider)).rejects.toBeInstanceOf(NotFoundException);
      expect((await service.findOne('bid-1', provider)).providerPhone).toBeUndefined();
      expect((await service.findOne('bid-1', seeker)).providerPhone).toBe('0311-2222222');
      await expect(service.findOne('bid-1', actor({ id: 'admin', role: 'admin' }))).resolves.toMatchObject({ id: 'bid-1' });
    });
  });

  describe('update / withdraw', () => {
    it('update saves a clean note and emits bid.updated to the seeker', async () => {
      const { prisma, gateway, service } = setup();
      prisma.bid.findUnique.mockResolvedValue(bidRow());
      prisma.bid.update.mockImplementation(async ({ data }: { data: Record<string, unknown> }) => bidRow(data));

      const updated = await service.update('bid-1', { providerId: 'provider-1', price: 900, note: 'Parts included' });

      expect(prisma.bid.update.mock.calls[0][0].data.note).toBe('Parts included');
      expect(updated.price).toBe(900);
      expect(gateway.emitBidUpdated).toHaveBeenCalledWith(
        'seeker-1',
        expect.objectContaining({ jobId: 'job-1', bidId: 'bid-1', id: 'bid-1', price: 900 }),
      );
      expect(gateway.emitBidPlaced).not.toHaveBeenCalled();
    });

    it('update blocks a note with contact details (422) and changes nothing', async () => {
      const { prisma, gateway, service } = setup();
      prisma.bid.findUnique.mockResolvedValue(bidRow());

      expect(await codeOf(service.update('bid-1', { providerId: 'provider-1', note: 'ring 0300-7654321' }))).toEqual({
        status: 422,
        code: 'CONTACT_BLOCKED',
      });
      expect(prisma.bid.update).not.toHaveBeenCalled();
      expect(gateway.emitBidUpdated).not.toHaveBeenCalled();
    });

    it('only the owning provider can change a bid, and only while pending', async () => {
      const { prisma, gateway, service } = setup();
      prisma.bid.findUnique.mockResolvedValue(null);
      await expect(service.update('missing', { providerId: 'provider-1', price: 900 })).rejects.toBeInstanceOf(NotFoundException);

      prisma.bid.findUnique.mockResolvedValue(bidRow());
      await expect(service.update('bid-1', { providerId: 'provider-2', price: 900 })).rejects.toBeInstanceOf(NotFoundException);
      await expect(service.withdraw('bid-1', 'provider-2')).rejects.toBeInstanceOf(NotFoundException);

      prisma.bid.findUnique.mockResolvedValue(bidRow({ status: 'ACCEPTED' }));
      await expect(service.update('bid-1', { providerId: 'provider-1', price: 900 })).rejects.toBeInstanceOf(ConflictException);
      await expect(service.withdraw('bid-1', 'provider-1')).rejects.toBeInstanceOf(ConflictException);

      expect(prisma.bid.update).not.toHaveBeenCalled();
      expect(prisma.bid.updateMany).not.toHaveBeenCalled();
      expect(gateway.emitBidUpdated).not.toHaveBeenCalled();
    });

    it('withdraw marks the bid WITHDRAWN and releases the held coins in the same transaction', async () => {
      const { prisma, gateway, wallets, service } = setup();
      prisma.bid.findUnique.mockResolvedValue(bidRow());
      prisma.bid.findUniqueOrThrow
        .mockResolvedValueOnce(bidRow({ status: 'WITHDRAWN' }))
        .mockResolvedValue(bidRow({ status: 'WITHDRAWN', feeRefundedAt: new Date() }));

      const withdrawn = await service.withdraw('bid-1', 'provider-1');

      expect(prisma.$transaction).toHaveBeenCalledTimes(1);
      expect(prisma.bid.updateMany).toHaveBeenCalledWith({ where: { id: 'bid-1', status: 'PENDING' }, data: { status: 'WITHDRAWN' } });
      expect(wallets.releaseBidFee).toHaveBeenCalledWith(
        prisma,
        expect.objectContaining({ id: 'bid-1', providerId: 'provider-1', feeCoins: 15 }),
        expect.any(String),
      );
      expect(withdrawn.status).toBe('WITHDRAWN');
      expect(withdrawn.feeRefunded).toBe(true);
      expect(gateway.emitBidUpdated).toHaveBeenCalledWith('seeker-1', expect.objectContaining({ bidId: 'bid-1', status: 'WITHDRAWN' }));
    });

    it('withdraw loses a race to an award cleanly (409)', async () => {
      const { prisma, wallets, service } = setup();
      prisma.bid.findUnique.mockResolvedValue(bidRow());
      prisma.bid.updateMany.mockResolvedValue({ count: 0 });
      await expect(service.withdraw('bid-1', 'provider-1')).rejects.toBeInstanceOf(ConflictException);
      expect(wallets.releaseBidFee).not.toHaveBeenCalled();
    });
  });
});
