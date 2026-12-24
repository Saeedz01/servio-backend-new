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
    },
    providerService: { findMany: vi.fn().mockResolvedValue([{ categoryId: 'cat-1' }]) },
    service: { findMany: vi.fn().mockResolvedValue([]) },
    job: { findUnique: vi.fn().mockResolvedValue(jobRow()) },
    serviceSubcategory: { findMany: vi.fn().mockResolvedValue([]) },
    providerTokenWallet: { findUnique: vi.fn() },
    platformSettings: { findUnique: vi.fn().mockResolvedValue(null) },
    bid: {
      create: vi.fn().mockImplementation(async ({ data }: { data: Record<string, unknown> }) => bidRow(data)),
      count: vi.fn().mockResolvedValue(0),
      findMany: vi.fn().mockResolvedValue([]),
      findUnique: vi.fn().mockResolvedValue(null),
      findUniqueOrThrow: vi.fn(),
      update: vi.fn(),
      updateMany: vi.fn().mockResolvedValue({ count: 1 }),
    },
    $queryRaw: vi.fn().mockResolvedValue([]),
    $transaction: vi.fn(),
  };
  prisma.$transaction.mockImplementation(async (fn: (tx: unknown) => unknown) => fn(prisma));
  return prisma;
}

function setup() {
  const prisma = makePrismaMock();
  const gateway = { emitBidPlaced: vi.fn(), emitBidUpdated: vi.fn() };
  const wallets = { charge: vi.fn().mockResolvedValue(85), refundBidFee: vi.fn() };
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
    it('charges the job bid fee inside the locked transaction and returns the new balance', async () => {
      const { prisma, gateway, wallets, service } = setup();

      const created = await service.create({ ...dto, note: 'Call me on 0300-7654321' });

      expect(prisma.$queryRaw).toHaveBeenCalledTimes(1); // FOR UPDATE row lock on the job
      const data = prisma.bid.create.mock.calls[0][0].data;
      expect(data.feeCoins).toBe(15);
      expect(data.note).not.toContain('0300-7654321');
      expect(wallets.charge).toHaveBeenCalledWith(prisma, 'provider-1', 15, 'BID_FEE', expect.objectContaining({ bidId: 'bid-1', jobId: 'job-1' }));
      expect(created.walletBalance).toBe(85);
      expect(created.status).toBe('PENDING');
      expect(created.price).toBe(1200);
      expect(created.provider.name).toBe('Rafiq Ahmed');
      expect(created).not.toHaveProperty('providerPhone');
      expect(gateway.emitBidPlaced).toHaveBeenCalledWith('seeker-1', expect.objectContaining({ id: 'bid-1', jobId: 'job-1' }));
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

    it('a free job charges nothing and reports the current balance', async () => {
      const { prisma, wallets, service } = setup();
      prisma.job.findUnique.mockResolvedValueOnce(jobRow({ leadFeeCoins: 0 }));
      prisma.providerTokenWallet.findUnique.mockResolvedValueOnce({ balance: 42 });
      const created = await service.create(dto);
      expect(wallets.charge).not.toHaveBeenCalled();
      expect(created.walletBalance).toBe(42);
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

    it('the provider phone is shown only to the seeker, and only once contact is unlocked', async () => {
      const { prisma, service } = setup();
      prisma.bid.findMany.mockResolvedValue([
        bidRow({ id: 'locked' }),
        bidRow({ id: 'shared', contactSharedAt: new Date() }),
        bidRow({ id: 'hired', status: 'ACCEPTED' }),
      ]);

      const forSeeker = await service.findAll(listBidsSchema.parse({}), seeker);
      expect(forSeeker.map((b) => b.providerPhone)).toEqual([undefined, '0311-2222222', '0311-2222222']);
      expect(forSeeker.map((b) => b.contactUnlocked)).toEqual([false, true, true]);

      const forProvider = await service.findAll(listBidsSchema.parse({}), provider);
      expect(forProvider.every((b) => b.providerPhone === undefined)).toBe(true);
    });

    it('findOne hides a bid from anyone but its seeker, its provider or an admin', async () => {
      const { prisma, service } = setup();
      prisma.bid.findUnique.mockResolvedValue(bidRow({ contactSharedAt: new Date() }));

      await expect(service.findOne('bid-1', otherSeeker)).rejects.toBeInstanceOf(NotFoundException);
      await expect(service.findOne('bid-1', otherProvider)).rejects.toBeInstanceOf(NotFoundException);
      expect((await service.findOne('bid-1', provider)).providerPhone).toBeUndefined();
      expect((await service.findOne('bid-1', seeker)).providerPhone).toBe('0311-2222222');
      await expect(service.findOne('bid-1', actor({ id: 'admin', role: 'admin' }))).resolves.toMatchObject({ id: 'bid-1' });
    });
  });

  describe('update / withdraw', () => {
    it('update masks the note and emits bid.updated to the seeker', async () => {
      const { prisma, gateway, service } = setup();
      prisma.bid.findUnique.mockResolvedValue(bidRow());
      prisma.bid.update.mockImplementation(async ({ data }: { data: Record<string, unknown> }) => bidRow(data));

      const updated = await service.update('bid-1', { providerId: 'provider-1', price: 900, note: 'ring 0300-7654321' });

      expect(prisma.bid.update.mock.calls[0][0].data.note).not.toContain('0300-7654321');
      expect(updated.price).toBe(900);
      expect(gateway.emitBidUpdated).toHaveBeenCalledWith(
        'seeker-1',
        expect.objectContaining({ jobId: 'job-1', bidId: 'bid-1', id: 'bid-1', price: 900 }),
      );
      expect(gateway.emitBidPlaced).not.toHaveBeenCalled();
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

    it('withdraw marks the bid WITHDRAWN without refunding the fee', async () => {
      const { prisma, gateway, wallets, service } = setup();
      prisma.bid.findUnique.mockResolvedValue(bidRow());
      prisma.bid.findUniqueOrThrow.mockResolvedValue(bidRow({ status: 'WITHDRAWN' }));

      const withdrawn = await service.withdraw('bid-1', 'provider-1');

      expect(prisma.bid.updateMany).toHaveBeenCalledWith({ where: { id: 'bid-1', status: 'PENDING' }, data: { status: 'WITHDRAWN' } });
      expect(withdrawn.status).toBe('WITHDRAWN');
      expect(withdrawn.feeRefunded).toBe(false);
      expect(wallets.refundBidFee).not.toHaveBeenCalled();
      expect(gateway.emitBidUpdated).toHaveBeenCalledWith('seeker-1', expect.objectContaining({ bidId: 'bid-1', status: 'WITHDRAWN' }));
    });

    it('withdraw loses a race to an award cleanly (409)', async () => {
      const { prisma, service } = setup();
      prisma.bid.findUnique.mockResolvedValue(bidRow());
      prisma.bid.updateMany.mockResolvedValue({ count: 0 });
      await expect(service.withdraw('bid-1', 'provider-1')).rejects.toBeInstanceOf(ConflictException);
    });
  });
});
