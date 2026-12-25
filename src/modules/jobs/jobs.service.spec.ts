import { BadRequestException, ConflictException, ForbiddenException, NotFoundException } from '@nestjs/common';
import { JobsService } from './jobs.service.js';
import type { PrismaService } from '../../prisma/prisma.service.js';
import type { ServioGateway } from '../../realtime/servio.gateway.js';
import type { WalletsService } from '../wallets/wallets.service.js';
import type { AuthUser } from '../../common/auth/auth-user.js';
import { listJobsSchema } from './dto/list-jobs.dto.js';
import { MASKED_PHONE } from './entities/job.entity.js';

// Mocked Prisma (no database). $transaction runs the callback against
// the same mock, so tx.* and prisma.* share one set of vi.fn()s. With
// no platformSettings row, the real SettingsService serves defaults
// (maxBidsPerJob 5, jobExpiryDays 7, contactVisibilityDays 30, default tiers).
function makePrismaMock() {
  const prisma = {
    user: { findUnique: vi.fn().mockResolvedValue(seekerUser()), update: vi.fn() },
    provider: { findMany: vi.fn().mockResolvedValue([]), findUnique: vi.fn().mockResolvedValue(null) },
    providerService: { findMany: vi.fn().mockResolvedValue([]) },
    service: { findMany: vi.fn().mockResolvedValue([]) },
    serviceCategory: { findUnique: vi.fn().mockResolvedValue({ id: 'cat-1', isActive: true, leadFeeCoins: 0 }) },
    job: {
      create: vi.fn(),
      findMany: vi.fn().mockResolvedValue([]),
      findUnique: vi.fn(),
      findUniqueOrThrow: vi.fn(),
      update: vi.fn(),
      updateMany: vi.fn(),
      delete: vi.fn(),
    },
    bid: {
      findUnique: vi.fn(),
      findMany: vi.fn().mockResolvedValue([]),
      update: vi.fn(),
      updateMany: vi.fn().mockResolvedValue({ count: 0 }),
      groupBy: vi.fn().mockResolvedValue([]),
    },
    contactReveal: { upsert: vi.fn(), findMany: vi.fn().mockResolvedValue([]) },
    contactViolation: { findMany: vi.fn().mockResolvedValue([]), create: vi.fn() },
    conversation: { findUnique: vi.fn().mockResolvedValue(null), create: vi.fn() },
    review: { groupBy: vi.fn().mockResolvedValue([]) },
    userReport: { count: vi.fn().mockResolvedValue(0) },
    suspensionHistory: { create: vi.fn() },
    platformSettings: { findUnique: vi.fn().mockResolvedValue(null) },
    $queryRaw: vi.fn().mockResolvedValue([]),
    $transaction: vi.fn(),
  };
  prisma.$transaction.mockImplementation(async (arg: unknown) =>
    typeof arg === 'function' ? (arg as (tx: unknown) => unknown)(prisma) : Promise.all(arg as unknown[]),
  );
  return prisma;
}

function makeGateway() {
  return {
    emitJobPosted: vi.fn(),
    emitJobAwarded: vi.fn(),
    emitJobDeleted: vi.fn(),
  };
}

function makeWallets() {
  return {
    releaseBidFee: vi.fn().mockResolvedValue(15),
    captureBidHold: vi.fn().mockResolvedValue(undefined),
    charge: vi.fn(),
    credit: vi.fn(),
  };
}

function setup() {
  const prisma = makePrismaMock();
  const gateway = makeGateway();
  const wallets = makeWallets();
  const service = new JobsService(
    prisma as unknown as PrismaService,
    gateway as unknown as ServioGateway,
    undefined,
    undefined,
    wallets as unknown as WalletsService,
  );
  return { prisma, gateway, wallets, service };
}

function actor(overrides: Partial<AuthUser> = {}): AuthUser {
  return { id: 'user-1', role: 'seeker', providerId: null, name: 'Ayesha', phone: '0300-1111111', status: 'ACTIVE', ...overrides };
}
const seeker = actor();
const otherSeeker = actor({ id: 'user-2' });
const admin = actor({ id: 'admin-1', role: 'admin' });
const provider = actor({ id: 'user-p', role: 'provider', providerId: 'provider-1', name: 'Rafiq' });

function seekerUser(role = 'seeker', overrides: Record<string, unknown> = {}) {
  return {
    id: 'user-1',
    name: 'Ayesha',
    phone: '0300-1111111',
    suspendedUntil: null,
    lastStrikeResetAt: null,
    role: { id: `role-${role}`, role, status: 'ACTIVE' },
    ...overrides,
  };
}

function jobRow(overrides: Record<string, unknown> = {}) {
  return {
    id: 'job-1',
    seekerId: 'user-1',
    categoryId: 'cat-1',
    title: 'Fan not working',
    description: 'Ceiling fan stopped.',
    originalText: '',
    address: 'Depalpur',
    latitude: 30.66,
    longitude: 73.65,
    locationName: 'Depalpur',
    budgetMin: null,
    budgetMax: 4000,
    urgency: 'FLEXIBLE',
    preferredDate: null,
    timeSlot: null,
    source: 'TEXT',
    leadFeeCoins: 15,
    expiresAt: new Date(Date.now() + 86_400_000),
    status: 'PENDING',
    offersSeenAt: null,
    requestedAt: new Date(),
    createdAt: new Date(),
    updatedAt: new Date(),
    seeker: { id: 'user-1', name: 'Ayesha', phone: '0300-1111111' },
    category: { id: 'cat-1', slug: 'electrician', name: 'Electrician' },
    ...overrides,
  };
}

function bidRow(overrides: Record<string, unknown> = {}) {
  return {
    id: 'bid-1',
    providerId: 'provider-1',
    jobId: 'job-1',
    price: 1500,
    status: 'PENDING',
    feeCoins: 15,
    feeRefundedAt: null,
    feeChargedAt: null,
    contactSharedAt: null,
    provider: { userId: 'user-p', user: { name: 'Rafiq', phone: '0311-2222222' } },
    ...overrides,
  };
}

const createDto = {
  seekerId: 'user-1',
  categoryId: 'cat-1',
  title: 'Fix fan',
  latitude: 30.66,
  longitude: 73.65,
  locationName: 'Depalpur',
};

describe('JobsService', () => {
  describe('create', () => {
    it('rejects bad coordinates, non-seekers and unknown or inactive categories without writing', async () => {
      const { prisma, service } = setup();
      await expect(service.create({ ...createDto, latitude: 0, longitude: 0 })).rejects.toBeInstanceOf(BadRequestException);

      prisma.user.findUnique.mockResolvedValueOnce(seekerUser('provider'));
      await expect(service.create(createDto)).rejects.toBeInstanceOf(ForbiddenException);

      prisma.serviceCategory.findUnique.mockResolvedValueOnce(null);
      await expect(service.create(createDto)).rejects.toBeInstanceOf(NotFoundException);
      prisma.serviceCategory.findUnique.mockResolvedValueOnce({ id: 'cat-1', isActive: false, leadFeeCoins: 0 });
      await expect(service.create(createDto)).rejects.toBeInstanceOf(NotFoundException);

      expect(prisma.job.create).not.toHaveBeenCalled();
    });

    it('a suspended seeker gets a 403 carrying suspendedUntil', async () => {
      const { prisma, service } = setup();
      const until = new Date(Date.now() + 3 * 86_400_000);
      prisma.user.findUnique.mockResolvedValue(seekerUser('seeker', { suspendedUntil: until }));

      const error = await service.create(createDto).catch((e: unknown) => e);
      expect(error).toBeInstanceOf(ForbiddenException);
      expect((error as ForbiddenException).getResponse()).toMatchObject({ suspendedUntil: until.toISOString() });
      expect(prisma.job.create).not.toHaveBeenCalled();
    });

    it('prices the bid fee from the budget, sets expiry and announces the job (area only) to its category', async () => {
      const { prisma, gateway, service } = setup();
      prisma.job.create.mockImplementation(async ({ data }: { data: Record<string, unknown> }) =>
        jobRow({ ...data, address: 'House 12, Street 4', latitude: 30.66789, longitude: 73.65432 }),
      );

      const before = Date.now();
      const created = await service.create({
        ...createDto,
        title: 'Fix fan',
        description: 'Ceiling fan makes noise',
        budgetMax: 4000,
      });

      const data = prisma.job.create.mock.calls[0][0].data;
      expect(data.leadFeeCoins).toBe(15); // 2001–5000 PKR tier
      expect(data.title).toBe('Fix fan');
      const expiresAt = (data.expiresAt as Date).getTime();
      expect(expiresAt).toBeGreaterThanOrEqual(before + 7 * 86_400_000);
      expect(expiresAt).toBeLessThanOrEqual(Date.now() + 7 * 86_400_000);

      expect(created.leadFeeCoins).toBe(15);
      expect(created.seeker.phone).toBe(MASKED_PHONE);
      expect(created.bidCount).toBe(0);
      expect(created.bidsLeft).toBe(5);
      // The seeker gets the exact place back...
      expect(created.address).toBe('House 12, Street 4');
      expect(created.latitude).toBe(30.66789);
      // ...providers are told the area and a rough pin only.
      const posted = gateway.emitJobPosted.mock.calls[0][1];
      expect(gateway.emitJobPosted.mock.calls[0][0]).toBe('cat-1');
      expect(posted).toMatchObject({ id: created.id, address: '', latitude: 30.67, longitude: 73.65 });
    });

    it('job text with contact details is blocked (422 CONTACT_BLOCKED) and nothing is saved or announced', async () => {
      const { prisma, gateway, service } = setup();

      const error = await service
        .create({ ...createDto, title: 'Fix fan, call 0300-1234567', description: 'Email me at ali@example.com' })
        .catch((e: unknown) => e);

      expect((error as { getStatus(): number }).getStatus()).toBe(422);
      expect((error as { getResponse(): unknown }).getResponse()).toMatchObject({ code: 'CONTACT_BLOCKED', action: 'WARNED' });
      expect(prisma.contactViolation.create).toHaveBeenCalledWith({
        data: expect.objectContaining({ userId: 'user-1', context: 'job' }),
      });
      expect(prisma.job.create).not.toHaveBeenCalled();
      expect(gateway.emitJobPosted).not.toHaveBeenCalled();
    });

    it('a category fee raises the bid fee above its budget tier', async () => {
      const { prisma, service } = setup();
      prisma.serviceCategory.findUnique.mockResolvedValue({ id: 'cat-1', isActive: true, leadFeeCoins: 30 });
      prisma.job.create.mockImplementation(async ({ data }: { data: Record<string, unknown> }) => jobRow(data));

      const created = await service.create({ ...createDto, budgetMax: 1000 });
      expect(created.leadFeeCoins).toBe(30);
    });
  });

  describe('findAll', () => {
    it('a seeker only ever sees their own jobs; an admin can filter by any seeker', async () => {
      const { prisma, service } = setup();
      await service.findAll(listJobsSchema.parse({ seekerId: '11111111-1111-4111-8111-111111111111' }), seeker);
      expect(prisma.job.findMany.mock.calls[0][0].where.seekerId).toBe('user-1');

      await service.findAll(listJobsSchema.parse({ seekerId: '11111111-1111-4111-8111-111111111111' }), admin);
      expect(prisma.job.findMany.mock.calls[1][0].where.seekerId).toBe('11111111-1111-4111-8111-111111111111');
    });

    it('a provider sees open, unexpired jobs in the categories they offer, with their own bid attached', async () => {
      const { prisma, service } = setup();
      prisma.providerService.findMany.mockResolvedValue([{ categoryId: 'cat-1' }]);
      prisma.bid.findMany.mockResolvedValue([
        // A pending offer (even one an old "share" marked) unlocks nothing: numbers only after hire.
        { id: 'bid-1', jobId: 'job-1', status: 'PENDING', price: 1500, contactSharedAt: new Date() },
      ]);
      prisma.job.findMany.mockResolvedValue([jobRow({ address: 'House 12', latitude: 30.66789, longitude: 73.65432 })]);
      prisma.bid.groupBy.mockResolvedValue([{ jobId: 'job-1', _count: { _all: 2 } }]);

      const [job] = await service.findAll(listJobsSchema.parse({}), provider);

      const where = prisma.job.findMany.mock.calls[0][0].where.AND[0];
      expect(where.status).toBe('PENDING');
      expect(where.categoryId).toEqual({ in: ['cat-1'] });
      expect(where.OR).toEqual([{ expiresAt: null }, { expiresAt: { gt: expect.any(Date) } }]);
      expect(job.bidCount).toBe(2);
      expect(job.bidsLeft).toBe(3);
      expect(job.myBid).toEqual({ id: 'bid-1', status: 'PENDING', price: 1500, contactUnlocked: false });
      expect(job.seeker.phone).toBe(MASKED_PHONE);
      // Not hired: no address and a rough pin.
      expect(job.address).toBe('');
      expect(job.latitude).toBe(30.67);
      expect(job.longitude).toBe(73.65);
    });

    it('with a saved location, a provider sees only jobs within their travel radius, nearest and most urgent first', async () => {
      const { prisma, service } = setup();
      prisma.providerService.findMany.mockResolvedValue([{ categoryId: 'cat-1' }]);
      // Base in Lahore, 10 km radius.
      prisma.provider.findUnique.mockResolvedValue({ lat: 31.52, lng: 74.35, travelRadiusKm: 10 });
      prisma.job.findMany.mockResolvedValue([
        jobRow({ id: 'far', latitude: 31.75, longitude: 74.35, urgency: 'NOW' }), // ~25 km
        jobRow({ id: 'near-flexible', latitude: 31.53, longitude: 74.35, urgency: 'FLEXIBLE' }), // ~1 km
        jobRow({ id: 'mid-now', latitude: 31.56, longitude: 74.35, urgency: 'NOW' }), // ~4.5 km
      ]);

      const jobs = await service.findAll(listJobsSchema.parse({}), provider);

      expect(jobs.map((j) => j.id)).toEqual(['mid-now', 'near-flexible']);
      expect(jobs[1].distanceKm).toBe(1.1);
      // The database is asked only for jobs inside the provider's box.
      const box = prisma.job.findMany.mock.calls[0][0].where.AND[2].OR[0];
      expect(box.latitude.gte).toBeLessThan(31.52);
      expect(box.latitude.lte).toBeGreaterThan(31.52);
    });

    it('a hired provider sees the phone and the exact place only while the contact reveal is active', async () => {
      const { prisma, service } = setup();
      prisma.providerService.findMany.mockResolvedValue([{ categoryId: 'cat-1' }]);
      prisma.bid.findMany.mockResolvedValue([{ id: 'bid-1', jobId: 'job-1', status: 'ACCEPTED', price: 1500 }]);
      prisma.job.findMany.mockResolvedValue([jobRow({ status: 'AWARDED', address: 'House 12', latitude: 30.66789 })]);
      prisma.contactReveal.findMany.mockResolvedValueOnce([
        { seekerId: 'user-1', providerId: 'provider-1', expiresAt: new Date(Date.now() + 86_400_000) },
      ]);

      const [active] = await service.findAll(listJobsSchema.parse({ status: 'AWARDED' }), provider);
      expect(active.myBid?.contactUnlocked).toBe(true);
      expect(active.seeker.phone).toBe('0300-1111111');
      expect(active.address).toBe('House 12');
      expect(active.latitude).toBe(30.66789);

      prisma.contactReveal.findMany.mockResolvedValueOnce([
        { seekerId: 'user-1', providerId: 'provider-1', expiresAt: new Date(Date.now() - 1000) },
      ]);
      const [expired] = await service.findAll(listJobsSchema.parse({ status: 'AWARDED' }), provider);
      expect(expired.myBid?.contactUnlocked).toBe(false);
      expect(expired.seeker.phone).toBe(MASKED_PHONE);
      expect(expired.address).toBe('House 12'); // still hired: the place stays known
    });

    it('a seeker list carries newOfferCount: open offers made after they last looked', async () => {
      const { prisma, service } = setup();
      const seenAt = new Date(Date.now() - 60_000);
      prisma.job.findMany.mockResolvedValue([
        jobRow({ id: 'job-1', offersSeenAt: seenAt }),
        jobRow({ id: 'job-2', offersSeenAt: null }),
        jobRow({ id: 'job-3', status: 'AWARDED' }),
      ]);
      prisma.bid.findMany.mockResolvedValue([
        { jobId: 'job-1', createdAt: new Date(seenAt.getTime() - 1000) },
        { jobId: 'job-1', createdAt: new Date() },
        { jobId: 'job-2', createdAt: new Date() },
        { jobId: 'job-2', createdAt: new Date() },
      ]);

      const jobs = await service.findAll(listJobsSchema.parse({}), seeker);

      expect(jobs.map((j) => j.newOfferCount)).toEqual([1, 2, 0]);
      expect(prisma.bid.findMany).toHaveBeenCalledWith({
        where: { jobId: { in: ['job-1', 'job-2'] }, status: 'PENDING' },
        select: { jobId: true, createdAt: true },
      });
    });

    it('a provider with no offered categories, or a suspended provider, gets an empty feed', async () => {
      const { prisma, service } = setup();
      expect(await service.findAll(listJobsSchema.parse({}), provider)).toEqual([]);
      expect(await service.findAll(listJobsSchema.parse({}), { ...provider, status: 'SUSPENDED' })).toEqual([]);
      expect(prisma.job.findMany).not.toHaveBeenCalled();
    });

    it('q searches title or description case-insensitively', async () => {
      const { prisma, service } = setup();
      await service.findAll(listJobsSchema.parse({ q: '  fan ' }), seeker);
      expect(prisma.job.findMany.mock.calls[0][0].where.OR).toEqual([
        { title: { contains: 'fan', mode: 'insensitive' } },
        { description: { contains: 'fan', mode: 'insensitive' } },
      ]);
    });
  });

  it('findOne: a provider cannot see a closed job they never bid on; the seeker phone stays masked', async () => {
    const { prisma, service } = setup();
    prisma.job.findUnique.mockResolvedValue(jobRow({ status: 'AWARDED' }));
    prisma.bid.findUnique.mockResolvedValue(null);
    await expect(service.findOne('job-1', provider)).rejects.toBeInstanceOf(NotFoundException);

    prisma.job.findUnique.mockResolvedValue(jobRow());
    const open = await service.findOne('job-1', provider);
    expect(open.seeker.phone).toBe(MASKED_PHONE);
    expect(open.myBid).toBeNull();
  });

  it('markOffersSeen: only the job seeker can mark the offers seen', async () => {
    const { prisma, service } = setup();
    prisma.job.findUnique.mockResolvedValue(null);
    await expect(service.markOffersSeen('job-1', seeker)).rejects.toBeInstanceOf(NotFoundException);

    prisma.job.findUnique.mockResolvedValue({ seekerId: 'user-1' });
    await expect(service.markOffersSeen('job-1', otherSeeker)).rejects.toBeInstanceOf(ForbiddenException);
    await expect(service.markOffersSeen('job-1', provider)).rejects.toBeInstanceOf(ForbiddenException);
    expect(prisma.job.update).not.toHaveBeenCalled();

    await expect(service.markOffersSeen('job-1', seeker)).resolves.toEqual({ ok: true });
    expect(prisma.job.update).toHaveBeenCalledWith({ where: { id: 'job-1' }, data: { offersSeenAt: expect.any(Date) } });
  });

  it('update: only the owner can edit, and only while open', async () => {
    const { prisma, service } = setup();
    prisma.job.findUnique.mockResolvedValue(jobRow());
    await expect(service.update('job-1', { title: 'x' }, otherSeeker)).rejects.toBeInstanceOf(ForbiddenException);

    prisma.job.findUnique.mockResolvedValue(jobRow({ status: 'AWARDED' }));
    await expect(service.update('job-1', { title: 'x' }, seeker)).rejects.toBeInstanceOf(ConflictException);
    expect(prisma.job.update).not.toHaveBeenCalled();
  });

  describe('award', () => {
    function awardSetup() {
      const ctx = setup();
      ctx.prisma.job.findUnique.mockResolvedValue(jobRow());
      ctx.prisma.bid.findUnique.mockResolvedValue(bidRow());
      ctx.prisma.job.update.mockResolvedValue(jobRow({ status: 'AWARDED' }));
      return ctx;
    }

    it('only the job seeker can award — not another seeker, not an admin', async () => {
      const { prisma, service } = awardSetup();
      await expect(service.award('job-1', { seekerId: 'user-2', bidId: 'bid-1' }, otherSeeker)).rejects.toBeInstanceOf(ForbiddenException);
      await expect(service.award('job-1', { seekerId: 'admin-1', bidId: 'bid-1' }, admin)).rejects.toBeInstanceOf(ForbiddenException);
      expect(prisma.$transaction).not.toHaveBeenCalled();
    });

    it('under a row lock: unlocks the pair, takes the hired hold, releases the other holds, rejects them, opens the chat and emits', async () => {
      const { prisma, gateway, wallets, service } = awardSetup();
      const others = [bidRow({ id: 'bid-2', providerId: 'provider-2' }), bidRow({ id: 'bid-3', providerId: 'provider-3' })];
      prisma.bid.findMany.mockResolvedValue(others);

      const awarded = await service.award('job-1', { seekerId: 'user-1', bidId: 'bid-1' }, seeker);

      expect(prisma.$queryRaw).toHaveBeenCalledTimes(1);
      expect(prisma.contactReveal.upsert).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { seekerId_providerId: { seekerId: 'user-1', providerId: 'provider-1' } },
          create: expect.objectContaining({ tokensCharged: 0, jobId: 'job-1' }),
        }),
      );
      expect(wallets.charge).not.toHaveBeenCalled();
      expect(wallets.captureBidHold).toHaveBeenCalledTimes(1);
      expect(wallets.captureBidHold).toHaveBeenCalledWith(prisma, expect.objectContaining({ id: 'bid-1' }));
      expect(prisma.bid.update).toHaveBeenCalledWith({ where: { id: 'bid-1' }, data: { status: 'ACCEPTED' } });
      expect(prisma.bid.findMany).toHaveBeenCalledWith({ where: { jobId: 'job-1', status: 'PENDING', id: { not: 'bid-1' } } });
      expect(wallets.releaseBidFee).toHaveBeenCalledTimes(2);
      expect(wallets.releaseBidFee).toHaveBeenCalledWith(prisma, others[0], expect.any(String));
      expect(wallets.releaseBidFee).toHaveBeenCalledWith(prisma, others[1], expect.any(String));
      expect(wallets.releaseBidFee.mock.invocationCallOrder[1]).toBeLessThan(prisma.bid.updateMany.mock.invocationCallOrder[0]);
      expect(prisma.bid.updateMany).toHaveBeenCalledWith({
        where: { jobId: 'job-1', status: 'PENDING', id: { not: 'bid-1' } },
        data: { status: 'REJECTED' },
      });
      expect(prisma.conversation.create).toHaveBeenCalledWith({
        data: { bookingId: null, jobId: 'job-1', bidId: 'bid-1', seekerId: 'user-1', providerId: 'provider-1' },
      });
      expect(awarded.status).toBe('AWARDED');
      expect(gateway.emitJobAwarded).toHaveBeenCalledWith('user-1', 'user-p', awarded);
    });

    it('reuses the offer chat if they talked before hiring', async () => {
      const { prisma, service } = awardSetup();
      prisma.conversation.findUnique.mockResolvedValue({ id: 'conv-1' });
      await service.award('job-1', { seekerId: 'user-1', bidId: 'bid-1' }, seeker);
      expect(prisma.conversation.findUnique).toHaveBeenCalledWith({ where: { bidId: 'bid-1' } });
      expect(prisma.conversation.create).not.toHaveBeenCalled();
    });

    it('rejects a closed job, a bid from another job, and a non-pending bid with no side effects', async () => {
      const { prisma, gateway, wallets, service } = awardSetup();
      const dto = { seekerId: 'user-1', bidId: 'bid-1' };

      prisma.job.findUnique.mockResolvedValue(jobRow({ status: 'CANCELLED' }));
      await expect(service.award('job-1', dto, seeker)).rejects.toBeInstanceOf(ConflictException);

      prisma.job.findUnique.mockResolvedValue(jobRow());
      prisma.bid.findUnique.mockResolvedValue(bidRow({ jobId: 'job-9' }));
      await expect(service.award('job-1', dto, seeker)).rejects.toBeInstanceOf(NotFoundException);

      prisma.bid.findUnique.mockResolvedValue(bidRow({ status: 'WITHDRAWN' }));
      await expect(service.award('job-1', dto, seeker)).rejects.toBeInstanceOf(ConflictException);

      expect(prisma.contactReveal.upsert).not.toHaveBeenCalled();
      expect(wallets.captureBidHold).not.toHaveBeenCalled();
      expect(wallets.releaseBidFee).not.toHaveBeenCalled();
      expect(prisma.bid.update).not.toHaveBeenCalled();
      expect(prisma.conversation.create).not.toHaveBeenCalled();
      expect(gateway.emitJobAwarded).not.toHaveBeenCalled();
    });
  });

  describe('cancel / remove / expiry release pending holds', () => {
    const pendingBids = [bidRow({ id: 'bid-1' }), bidRow({ id: 'bid-2', providerId: 'provider-2' })];

    it('cancel releases every pending hold, rejects the bids and marks the job CANCELLED', async () => {
      const { prisma, wallets, service } = setup();
      prisma.job.findUnique.mockResolvedValue(jobRow());
      prisma.bid.findMany.mockResolvedValue(pendingBids);
      prisma.job.update.mockResolvedValue(jobRow({ status: 'CANCELLED' }));

      const cancelled = await service.cancel('job-1', seeker);

      expect(prisma.$queryRaw).toHaveBeenCalled();
      expect(prisma.bid.findMany).toHaveBeenCalledWith({ where: { jobId: 'job-1', status: 'PENDING' } });
      expect(wallets.releaseBidFee).toHaveBeenCalledTimes(2);
      expect(wallets.releaseBidFee).toHaveBeenCalledWith(prisma, pendingBids[0], expect.any(String), null);
      expect(wallets.releaseBidFee).toHaveBeenCalledWith(prisma, pendingBids[1], expect.any(String), null);
      expect(prisma.bid.updateMany).toHaveBeenCalledWith({
        where: { jobId: 'job-1', status: 'PENDING' },
        data: { status: 'REJECTED' },
      });
      expect(prisma.job.update.mock.calls[0][0].data).toEqual({ status: 'CANCELLED' });
      expect(cancelled.status).toBe('CANCELLED');
    });

    it('an admin cancel records the admin on the releases', async () => {
      const { prisma, wallets, service } = setup();
      prisma.job.findUnique.mockResolvedValue(jobRow());
      prisma.bid.findMany.mockResolvedValue([pendingBids[0]]);
      prisma.job.update.mockResolvedValue(jobRow({ status: 'CANCELLED' }));

      await service.cancel('job-1', admin);
      expect(wallets.releaseBidFee).toHaveBeenCalledWith(prisma, pendingBids[0], expect.any(String), 'admin-1');
    });

    it('cancel refuses a non-owner and a job that is no longer open, releasing nothing', async () => {
      const { prisma, wallets, service } = setup();
      prisma.job.findUnique.mockResolvedValue(jobRow());
      await expect(service.cancel('job-1', otherSeeker)).rejects.toBeInstanceOf(ForbiddenException);

      prisma.job.findUnique.mockResolvedValue(jobRow({ status: 'AWARDED' }));
      await expect(service.cancel('job-1', seeker)).rejects.toBeInstanceOf(ConflictException);

      expect(wallets.releaseBidFee).not.toHaveBeenCalled();
      expect(prisma.job.update).not.toHaveBeenCalled();
    });

    it('remove releases pending holds, deletes the job and emits job.deleted', async () => {
      const { prisma, gateway, wallets, service } = setup();
      prisma.job.findUnique.mockResolvedValue(jobRow());
      prisma.bid.findMany.mockResolvedValue(pendingBids);
      prisma.job.update.mockResolvedValue(jobRow({ status: 'CANCELLED' }));

      const removed = await service.remove('job-1', seeker);

      expect(wallets.releaseBidFee).toHaveBeenCalledTimes(2);
      expect(prisma.job.delete).toHaveBeenCalledWith({ where: { id: 'job-1' } });
      expect(gateway.emitJobDeleted).toHaveBeenCalledWith('user-1', removed);
    });

    it('remove of a missing or foreign job deletes nothing', async () => {
      const { prisma, gateway, service } = setup();
      prisma.job.findUnique.mockResolvedValue(null);
      await expect(service.remove('job-1', seeker)).rejects.toBeInstanceOf(NotFoundException);
      prisma.job.findUnique.mockResolvedValue(jobRow());
      await expect(service.remove('job-1', otherSeeker)).rejects.toBeInstanceOf(ForbiddenException);
      expect(prisma.job.delete).not.toHaveBeenCalled();
      expect(gateway.emitJobDeleted).not.toHaveBeenCalled();
    });

    it('expireDueJobs expires open jobs past expiresAt releasing their holds, skipping any that closed meanwhile', async () => {
      const { prisma, wallets, service } = setup();
      const now = new Date();
      prisma.job.findMany.mockResolvedValue([{ id: 'job-1' }, { id: 'job-2' }]);
      prisma.job.findUnique.mockImplementation(async ({ where }: { where: { id: string } }) =>
        where.id === 'job-1' ? jobRow() : jobRow({ id: 'job-2', status: 'AWARDED' }),
      );
      prisma.bid.findMany.mockResolvedValue([pendingBids[0]]);

      const expired = await service.expireDueJobs(now);

      expect(expired).toBe(1);
      expect(prisma.job.findMany.mock.calls[0][0].where).toEqual({ status: 'PENDING', expiresAt: { lte: now } });
      expect(wallets.releaseBidFee).toHaveBeenCalledTimes(1);
      expect(prisma.job.update).toHaveBeenCalledTimes(1);
      expect(prisma.job.update).toHaveBeenCalledWith({ where: { id: 'job-1' }, data: { status: 'EXPIRED' } });
    });
  });

  it('complete: only an AWARDED job can be marked done, by its seeker', async () => {
    const { prisma, service } = setup();
    prisma.job.findUnique.mockResolvedValue(jobRow({ status: 'AWARDED' }));
    await expect(service.complete('job-1', otherSeeker)).rejects.toBeInstanceOf(ForbiddenException);

    prisma.job.updateMany.mockResolvedValue({ count: 0 });
    await expect(service.complete('job-1', seeker)).rejects.toBeInstanceOf(ConflictException);

    prisma.job.updateMany.mockResolvedValue({ count: 1 });
    prisma.job.findUniqueOrThrow.mockResolvedValue(jobRow({ status: 'COMPLETED' }));
    const done = await service.complete('job-1', seeker);
    expect(prisma.job.updateMany).toHaveBeenLastCalledWith({
      where: { id: 'job-1', status: 'AWARDED' },
      data: { status: 'COMPLETED' },
    });
    expect(done.status).toBe('COMPLETED');
  });

  it('recommendProviders: nearest first within the radius, no-location providers dropped, about masked', async () => {
    const { prisma, service } = setup();
    const base = {
      profilePic: '',
      locationName: 'Depalpur',
      visitCharges: 200,
      priceMin: 1000,
      priceMax: 3000,
      providerServices: [{ experience: 3 }],
      services: [],
    };
    prisma.provider.findMany.mockResolvedValue([
      { ...base, id: 'far', userId: 'u-far', lat: 30.75, lng: 73.65, about: 'Far', user: { name: 'Far' } },
      { ...base, id: 'near', userId: 'u-near', lat: 30.661, lng: 73.651, about: 'Call 0300-1234567', user: { name: 'Near' } },
      { ...base, id: 'nowhere', userId: 'u-x', lat: 0, lng: 0, about: '', user: { name: 'Nowhere' } },
      { ...base, id: 'outside', userId: 'u-o', lat: 31.6, lng: 74.3, about: '', user: { name: 'Lahore' } },
    ]);

    const ranked = await service.recommendProviders({ categoryId: 'cat-1', lat: 30.66, lng: 73.65, radiusKm: 25, limit: 3 });

    expect(ranked.map((p) => p.providerId)).toEqual(['near', 'far']);
    expect(ranked[0].about).not.toContain('0300-1234567');
    expect(ranked[0]).not.toHaveProperty('phone');
  });

  it('listJobsSchema: q is trimmed, bounded, and optional', () => {
    expect(listJobsSchema.parse({ q: '  fan  ' }).q).toBe('fan');
    expect(listJobsSchema.parse({}).q).toBeUndefined();
    expect(listJobsSchema.safeParse({ q: 'x'.repeat(201) }).success).toBe(false);
  });
});
