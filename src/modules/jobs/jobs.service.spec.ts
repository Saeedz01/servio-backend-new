import { BadRequestException, ConflictException, ForbiddenException, NotFoundException } from '@nestjs/common';
import { JobsService } from './jobs.service.js';
import type { PrismaService } from '../../prisma/prisma.service.js';
import { deleteJobSchema } from './dto/delete-job.dto.js';
import { listJobsSchema } from './dto/list-jobs.dto.js';
import { MASKED_PHONE } from './entities/job.entity.js';

// A fake PrismaService: every database method is a vi.fn() the test
// controls. No real database is touched. The seeker gate reads
// user.findUnique, so it defaults to an unsuspended seeker;
// tests that need another seeker override it.
function makePrismaMock() {
  return {
    user: { findUnique: vi.fn().mockResolvedValue(seekerUser('seeker')), update: vi.fn() },
    provider: { findUnique: vi.fn() },
    providerService: { findMany: vi.fn().mockResolvedValue([]) },
    service: { findMany: vi.fn() },
    serviceCategory: { findUnique: vi.fn() },
    job: {
      create: vi.fn(),
      findMany: vi.fn(),
      findUnique: vi.fn(),
      update: vi.fn(),
      delete: vi.fn(),
    },
    bid: { findUnique: vi.fn(), findMany: vi.fn(), update: vi.fn(), updateMany: vi.fn() },
    contactReveal: { findUnique: vi.fn(), count: vi.fn(), create: vi.fn(), update: vi.fn() },
    conversation: { findUnique: vi.fn(), create: vi.fn() },
    providerTokenWallet: { findUnique: vi.fn(), updateMany: vi.fn() },
    userReport: { count: vi.fn().mockResolvedValue(0) },
    suspensionHistory: { create: vi.fn() },
    platformSettings: { findUnique: vi.fn().mockResolvedValue(null) },
    $transaction: vi.fn(),
  };
}

function revealRow(overrides: Record<string, unknown> = {}) {
  return {
    id: 'reveal-1',
    providerId: 'provider-1',
    seekerId: 'user-1',
    jobId: 'job-1',
    tokensCharged: 1,
    expiresAt: null,
    createdAt: new Date(),
    updatedAt: new Date(),
    ...overrides,
  };
}

const categoryRow = { id: 'cat-1', slug: 'electrician', name: 'Electrician' };

function jobRow(overrides: Record<string, unknown> = {}) {
  return {
    id: 'job-1',
    seekerId: 'user-1',
    categoryId: 'cat-1',
    title: 'Fan not working',
    description: 'Ceiling fan stopped.',
    address: 'Depalpur',
    latitude: 30.66,
    longitude: 73.65,
    locationName: 'Depalpur',
    status: 'PENDING',
    requestedAt: new Date(),
    createdAt: new Date(),
    updatedAt: new Date(),
    seeker: { id: 'user-1', name: 'Ayesha', phone: '0300-1111111' },
    category: categoryRow,
    ...overrides,
  };
}

function seekerUser(role: string, overrides: Record<string, unknown> = {}) {
  return {
    id: 'user-1',
    name: 'Ayesha',
    phone: '0300-1111111',
    password: 'hashed',
    roleId: 'role-seeker',
    suspendedUntil: null,
    lastStrikeResetAt: null,
    role: { id: 'role-seeker', role, status: 'ACTIVE' },
    ...overrides,
  };
}

describe('JobsService', () => {
  it('create: rejects a user who is not a seeker', async () => {
    const prisma = makePrismaMock();
    prisma.user.findUnique.mockResolvedValue(seekerUser('provider'));
    const service = new JobsService(prisma as unknown as PrismaService);

    await expect(
      service.create({ seekerId: 'user-1', categoryId: 'cat-1', title: 'Fix fan', latitude: 30.66, longitude: 73.65, locationName: 'Depalpur' }),
    ).rejects.toBeInstanceOf(ForbiddenException);
  });

  it('create: rejects an unknown seeker and an unknown category', async () => {
    const prisma = makePrismaMock();
    prisma.user.findUnique.mockResolvedValue(null);
    const service = new JobsService(prisma as unknown as PrismaService);

    await expect(
      service.create({ seekerId: 'missing', categoryId: 'cat-1', title: 'Fix fan', latitude: 30.66, longitude: 73.65, locationName: 'Depalpur' }),
    ).rejects.toBeInstanceOf(NotFoundException);

    prisma.user.findUnique.mockResolvedValue(seekerUser('seeker'));
    prisma.serviceCategory.findUnique.mockResolvedValue(null);
    await expect(
      service.create({ seekerId: 'user-1', categoryId: 'missing', title: 'Fix fan', latitude: 30.66, longitude: 73.65, locationName: 'Depalpur' }),
    ).rejects.toBeInstanceOf(NotFoundException);
  });

  it('create: creates a pending job with the seeker and category attached', async () => {
    const prisma = makePrismaMock();
    prisma.user.findUnique.mockResolvedValue(seekerUser('seeker'));
    prisma.serviceCategory.findUnique.mockResolvedValue(categoryRow);
    prisma.job.create.mockImplementation(async ({ data }: { data: Record<string, unknown> }) =>
      jobRow({ title: data.title }),
    );
    const service = new JobsService(prisma as unknown as PrismaService);

    const created = await service.create({
      seekerId: 'user-1',
      categoryId: 'cat-1',
      title: 'Fix fan',
      latitude: 30.66,
      longitude: 73.65,
      locationName: 'Depalpur',
    });

    expect(created.status).toBe('PENDING');
    expect(created.seeker.name).toBe('Ayesha');
    expect(created.category.slug).toBe('electrician');
  });

  it('create: a suspended seeker gets a 403 carrying suspendedUntil, and an expired suspension lets the job through', async () => {
    const prisma = makePrismaMock();
    const until = new Date(Date.now() + 60_000);
    prisma.user.findUnique.mockResolvedValue({ ...seekerUser('seeker'), suspendedUntil: until });
    const service = new JobsService(prisma as unknown as PrismaService);
    const dto = {
      seekerId: 'user-1',
      categoryId: 'cat-1',
      title: 'Fix fan',
      latitude: 30.66,
      longitude: 73.65,
      locationName: 'Depalpur',
    };

    try {
      await service.create(dto);
      expect.unreachable('a suspended seeker should not post a job');
    } catch (error) {
      expect(error).toBeInstanceOf(ForbiddenException);
      const response = (error as ForbiddenException).getResponse() as Record<string, unknown>;
      expect(response.suspendedUntil).toBe(until.toISOString());
    }
    expect(prisma.job.create).not.toHaveBeenCalled();

    prisma.user.findUnique.mockResolvedValue({
      ...seekerUser('seeker'),
      suspendedUntil: new Date(Date.now() - 1000),
    });
    prisma.serviceCategory.findUnique.mockResolvedValue(categoryRow);
    prisma.job.create.mockResolvedValue(jobRow());
    const created = await service.create(dto);
    expect(created.status).toBe('PENDING');
    expect(prisma.user.update).toHaveBeenCalledTimes(1);
  });

  it('findAll: with providerId, only returns jobs in categories the provider offers', async () => {
    const prisma = makePrismaMock();
    prisma.provider.findUnique.mockResolvedValue({
      id: 'provider-1',
      user: { status: 'ACTIVE' },
    });
    prisma.providerService.findMany.mockResolvedValue([
      { categoryId: 'cat-1' },
      { categoryId: 'cat-3' },
    ]);
    prisma.job.findMany.mockResolvedValue([jobRow()]);
    const service = new JobsService(prisma as unknown as PrismaService);

    const jobs = await service.findAll({ providerId: 'provider-1' });

    expect(jobs).toHaveLength(1);
    const where = prisma.job.findMany.mock.calls[0][0].where as Record<string, unknown>;
    expect(where.categoryId).toEqual({ in: ['cat-1', 'cat-3'] });
    expect(prisma.service.findMany).not.toHaveBeenCalled();
  });

  it('findAll: with providerId, returns nothing when the provider has no services', async () => {
    const prisma = makePrismaMock();
    prisma.provider.findUnique.mockResolvedValue({
      id: 'provider-1',
      user: { status: 'ACTIVE' },
    });
    prisma.providerService.findMany.mockResolvedValue([]);
    prisma.service.findMany.mockResolvedValue([]);
    const service = new JobsService(prisma as unknown as PrismaService);

    const jobs = await service.findAll({ providerId: 'provider-1' });

    expect(jobs).toEqual([]);
    expect(prisma.job.findMany).not.toHaveBeenCalled();
  });

  it('findAll: with providerId + AWARDED, returns jobs won via ACCEPTED bids (no category filter)', async () => {
    const prisma = makePrismaMock();
    prisma.provider.findUnique.mockResolvedValue({
      id: 'provider-1',
      user: { status: 'ACTIVE' },
    });
    prisma.bid.findMany.mockResolvedValue([{ jobId: 'job-1' }, { jobId: 'job-9' }]);
    prisma.job.findMany.mockResolvedValue([jobRow({ status: 'AWARDED' })]);
    const service = new JobsService(prisma as unknown as PrismaService);

    const jobs = await service.findAll({ providerId: 'provider-1', status: 'AWARDED' });

    expect(jobs).toHaveLength(1);
    expect(prisma.providerService.findMany).not.toHaveBeenCalled();
    const where = prisma.job.findMany.mock.calls[0][0].where as Record<string, unknown>;
    expect(where.id).toEqual({ in: ['job-1', 'job-9'] });
    expect(where.status).toBe('AWARDED');
    expect(where.categoryId).toBeUndefined();
  });

  it('findAll: with providerId + AWARDED, an awarded job is visible even when its category is not the provider primary', async () => {
    const prisma = makePrismaMock();
    prisma.provider.findUnique.mockResolvedValue({
      id: 'provider-1',
      user: { status: 'ACTIVE' },
    });
    // The provider's only registered category is Electrician
    // (cat-1, primary); the awarded job is Plumber (cat-2).
    // The AWARDED path must not consult the category filter at
    // all — the ACCEPTED bid is the lookup.
    prisma.bid.findMany.mockResolvedValue([{ jobId: 'job-1' }]);
    prisma.job.findMany.mockResolvedValue([
      jobRow({ status: 'AWARDED', categoryId: 'cat-2' }),
    ]);
    const service = new JobsService(prisma as unknown as PrismaService);

    const jobs = await service.findAll({ providerId: 'provider-1', status: 'AWARDED' });

    expect(jobs).toHaveLength(1);
    expect(jobs[0].categoryId).toBe('cat-2');
    expect(prisma.bid.findMany).toHaveBeenCalledWith({
      where: { providerId: 'provider-1', status: 'ACCEPTED' },
      select: { jobId: true },
    });
    expect(prisma.providerService.findMany).not.toHaveBeenCalled();
    expect(prisma.service.findMany).not.toHaveBeenCalled();
    const where = prisma.job.findMany.mock.calls[0][0].where as Record<string, unknown>;
    expect(where.id).toEqual({ in: ['job-1'] });
    expect(where.categoryId).toBeUndefined();

    // Contrast: the same provider's OPEN feed excludes cat-2.
    prisma.providerService.findMany.mockResolvedValue([{ categoryId: 'cat-1' }]);
    prisma.job.findMany.mockResolvedValue([]);
    await service.findAll({ providerId: 'provider-1' });
    const openWhere = prisma.job.findMany.mock.calls[1][0].where as Record<string, unknown>;
    expect(openWhere.categoryId).toEqual({ in: ['cat-1'] });
  });

  it('findAll: with providerId, a SUSPENDED provider gets an empty feed and no job query runs', async () => {
    const prisma = makePrismaMock();
    prisma.provider.findUnique.mockResolvedValue({
      id: 'provider-1',
      user: { status: 'SUSPENDED' },
    });
    prisma.providerService.findMany.mockResolvedValue([{ categoryId: 'cat-1' }]);
    const service = new JobsService(prisma as unknown as PrismaService);

    // The other filters are irrelevant once the provider is
    // suspended: the feed is empty whatever they say.
    const jobs = await service.findAll({
      providerId: 'provider-1',
      categoryId: 'cat-1',
      q: 'fan',
      status: 'PENDING',
    });

    expect(jobs).toEqual([]);
    expect(prisma.providerService.findMany).not.toHaveBeenCalled();
    expect(prisma.service.findMany).not.toHaveBeenCalled();
    expect(prisma.job.findMany).not.toHaveBeenCalled();
  });

  it('findAll: with providerId, rejects an unknown provider and an unmatched category', async () => {
    const prisma = makePrismaMock();
    prisma.provider.findUnique.mockResolvedValue(null);
    const service = new JobsService(prisma as unknown as PrismaService);

    await expect(service.findAll({ providerId: 'missing' })).rejects.toBeInstanceOf(
      NotFoundException,
    );

    prisma.provider.findUnique.mockResolvedValue({
      id: 'provider-1',
      user: { status: 'ACTIVE' },
    });
    prisma.providerService.findMany.mockResolvedValue([{ categoryId: 'cat-1' }]);
    const jobs = await service.findAll({ providerId: 'provider-1', categoryId: 'cat-2' });
    expect(jobs).toEqual([]);
  });

  it('findAll: q matches the title or description, case-insensitively, alongside other filters', async () => {
    const prisma = makePrismaMock();
    prisma.job.findMany.mockResolvedValue([jobRow()]);
    const service = new JobsService(prisma as unknown as PrismaService);

    const jobs = await service.findAll({ q: 'FAN', seekerId: 'user-1', status: 'PENDING' });

    expect(jobs).toHaveLength(1);
    const where = prisma.job.findMany.mock.calls[0][0].where as Record<string, unknown>;
    expect(where.seekerId).toBe('user-1');
    expect(where.status).toBe('PENDING');
    expect(where.OR).toEqual([
      { title: { contains: 'FAN', mode: 'insensitive' } },
      { description: { contains: 'FAN', mode: 'insensitive' } },
    ]);
  });

  it('findAll: a blank or absent q adds no search filter', async () => {
    const prisma = makePrismaMock();
    prisma.job.findMany.mockResolvedValue([jobRow()]);
    const service = new JobsService(prisma as unknown as PrismaService);

    await service.findAll({ q: '   ' });
    const blankWhere = prisma.job.findMany.mock.calls[0][0].where as Record<string, unknown>;
    expect(blankWhere.OR).toBeUndefined();

    await service.findAll({});
    const plainWhere = prisma.job.findMany.mock.calls[1][0].where as Record<string, unknown>;
    expect(plainWhere.OR).toBeUndefined();
  });

  it('update: rejects edits to a job that is no longer pending', async () => {
    const prisma = makePrismaMock();
    prisma.job.findUnique.mockResolvedValue(jobRow({ status: 'AWARDED' }));
    const service = new JobsService(prisma as unknown as PrismaService);

    await expect(service.update('job-1', { title: 'New title' })).rejects.toBeInstanceOf(
      ConflictException,
    );
  });

  it('award: awards the job, accepts the picked bid, rejects the rest', async () => {
    const prisma = makePrismaMock();
    prisma.job.findUnique.mockResolvedValue(jobRow());
    prisma.bid.findUnique.mockResolvedValue({
      id: 'bid-1',
      jobId: 'job-1',
      providerId: 'provider-1',
      status: 'PENDING',
    });
    prisma.provider.findUnique.mockResolvedValue({ id: 'provider-1', userId: 'user-provider-1' });
    prisma.contactReveal.findUnique.mockResolvedValue(null);
    prisma.providerTokenWallet.updateMany.mockResolvedValue({ count: 1 });
    prisma.conversation.findUnique.mockResolvedValue(null);
    prisma.job.update.mockResolvedValue(jobRow({ status: 'AWARDED' }));
    prisma.bid.update.mockResolvedValue({ id: 'bid-1', status: 'ACCEPTED' });
    prisma.bid.updateMany.mockResolvedValue({ count: 1 });
    prisma.$transaction.mockImplementation((cb: (tx: unknown) => unknown) => cb(prisma));
    const service = new JobsService(prisma as unknown as PrismaService);

    const awarded = await service.award('job-1', { bidId: 'bid-1' });

    expect(awarded.status).toBe('AWARDED');
    expect(prisma.bid.update).toHaveBeenCalledWith({
      where: { id: 'bid-1' },
      data: { status: 'ACCEPTED' },
    });
    expect(prisma.bid.updateMany).toHaveBeenCalledWith({
      where: { jobId: 'job-1', status: 'PENDING', id: { not: 'bid-1' } },
      data: { status: 'REJECTED' },
    });
  });

  it('award: charges exactly 1 coin for the contact unlock, creates the job conversation, and emits job.awarded', async () => {
    const prisma = makePrismaMock();
    const gateway = { emitJobAwarded: vi.fn() };
    prisma.job.findUnique.mockResolvedValue(jobRow());
    prisma.bid.findUnique.mockResolvedValue({
      id: 'bid-1',
      jobId: 'job-1',
      providerId: 'provider-1',
      status: 'PENDING',
    });
    prisma.provider.findUnique.mockResolvedValue({ id: 'provider-1', userId: 'user-provider-1' });
    prisma.contactReveal.findUnique.mockResolvedValue(null);
    prisma.providerTokenWallet.updateMany.mockResolvedValue({ count: 1 });
    prisma.contactReveal.create.mockResolvedValue(revealRow({ jobId: null, tokensCharged: 1 }));
    prisma.conversation.findUnique.mockResolvedValue(null);
    prisma.conversation.create.mockResolvedValue({ id: 'conversation-1', jobId: 'job-1' });
    prisma.job.update.mockResolvedValue(jobRow({ status: 'AWARDED' }));
    prisma.bid.update.mockResolvedValue({ id: 'bid-1', status: 'ACCEPTED' });
    prisma.bid.updateMany.mockResolvedValue({ count: 1 });
    prisma.$transaction.mockImplementation((cb: (tx: unknown) => unknown) => cb(prisma));
    const service = new JobsService(
      prisma as unknown as PrismaService,
      gateway as unknown as Parameters<typeof JobsService>[1],
    );

    const awarded = await service.award('job-1', { bidId: 'bid-1' });

    expect(awarded.status).toBe('AWARDED');
    // 1-coin unlock: the awarded provider is charged exactly 1,
    // a ContactReveal row records it, and a NULL jobId means it
    // consumes no per-job cap slot. Phone visibility ends at the
    // configured contactVisibilityDays.
    expect(prisma.providerTokenWallet.updateMany).toHaveBeenCalledWith({
      where: { providerId: 'provider-1', balance: { gte: 1 } },
      data: { balance: { decrement: 1 } },
    });
    expect(prisma.contactReveal.create).toHaveBeenCalledWith({
      data: {
        providerId: 'provider-1',
        seekerId: 'user-1',
        jobId: null,
        tokensCharged: 1,
        expiresAt: expect.any(Date),
      },
    });
    expect(prisma.conversation.create).toHaveBeenCalledWith({
      data: { bookingId: null, jobId: 'job-1', seekerId: 'user-1', providerId: 'provider-1' },
    });
    expect(gateway.emitJobAwarded).toHaveBeenCalledWith('user-1', 'user-provider-1', awarded);
  });

  it('award: reuses an existing reveal and conversation, charging nothing and duplicating neither', async () => {
    const prisma = makePrismaMock();
    const gateway = { emitJobAwarded: vi.fn() };
    prisma.job.findUnique.mockResolvedValue(jobRow());
    prisma.bid.findUnique.mockResolvedValue({
      id: 'bid-1',
      jobId: 'job-1',
      providerId: 'provider-1',
      status: 'PENDING',
    });
    prisma.provider.findUnique.mockResolvedValue({ id: 'provider-1', userId: 'user-provider-1' });
    // The pair already paid for a reveal on this job; the row stays
    // exactly as it was, and a conversation already exists for it.
    prisma.contactReveal.findUnique.mockResolvedValue(revealRow());
    prisma.conversation.findUnique.mockResolvedValue({ id: 'conversation-1', jobId: 'job-1' });
    prisma.job.update.mockResolvedValue(jobRow({ status: 'AWARDED' }));
    prisma.bid.update.mockResolvedValue({ id: 'bid-1', status: 'ACCEPTED' });
    prisma.bid.updateMany.mockResolvedValue({ count: 0 });
    prisma.$transaction.mockImplementation((cb: (tx: unknown) => unknown) => cb(prisma));
    const service = new JobsService(
      prisma as unknown as PrismaService,
      gateway as unknown as Parameters<typeof JobsService>[1],
    );

    const awarded = await service.award('job-1', { bidId: 'bid-1' });

    expect(awarded.status).toBe('AWARDED');
    expect(prisma.contactReveal.create).not.toHaveBeenCalled();
    expect(prisma.conversation.create).not.toHaveBeenCalled();
    expect(prisma.providerTokenWallet.updateMany).not.toHaveBeenCalled();
    expect(gateway.emitJobAwarded).toHaveBeenCalledTimes(1);
  });

  it('award: an expired pair reveal is charged 1 coin again and refreshed in place', async () => {
    const prisma = makePrismaMock();
    prisma.job.findUnique.mockResolvedValue(jobRow());
    prisma.bid.findUnique.mockResolvedValue({
      id: 'bid-1', jobId: 'job-1', providerId: 'provider-1', status: 'PENDING',
    });
    prisma.provider.findUnique.mockResolvedValue({ id: 'provider-1', userId: 'user-provider-1' });
    prisma.contactReveal.findUnique.mockResolvedValue(
      revealRow({ expiresAt: new Date(Date.now() - 1000) }),
    );
    prisma.providerTokenWallet.updateMany.mockResolvedValue({ count: 1 });
    prisma.conversation.findUnique.mockResolvedValue(null);
    prisma.job.update.mockResolvedValue(jobRow({ status: 'AWARDED' }));
    prisma.bid.update.mockResolvedValue({ id: 'bid-1', status: 'ACCEPTED' });
    prisma.bid.updateMany.mockResolvedValue({ count: 0 });
    prisma.$transaction.mockImplementation((cb: (tx: unknown) => unknown) => cb(prisma));
    const service = new JobsService(prisma as unknown as PrismaService);

    await service.award('job-1', { bidId: 'bid-1' });

    expect(prisma.providerTokenWallet.updateMany).toHaveBeenCalledWith({
      where: { providerId: 'provider-1', balance: { gte: 1 } },
      data: { balance: { decrement: 1 } },
    });
    expect(prisma.contactReveal.update).toHaveBeenCalledWith({
      where: { seekerId_providerId: { seekerId: 'user-1', providerId: 'provider-1' } },
      data: { expiresAt: expect.any(Date), jobId: null, tokensCharged: 1 },
    });
    expect(prisma.contactReveal.create).not.toHaveBeenCalled();
  });

  it('award: a provider with no coins fails the award with nothing changed', async () => {
    const prisma = makePrismaMock();
    const gateway = { emitJobAwarded: vi.fn() };
    prisma.job.findUnique.mockResolvedValue(jobRow());
    prisma.bid.findUnique.mockResolvedValue({
      id: 'bid-1', jobId: 'job-1', providerId: 'provider-1', status: 'PENDING',
    });
    prisma.provider.findUnique.mockResolvedValue({ id: 'provider-1', userId: 'user-provider-1' });
    prisma.contactReveal.findUnique.mockResolvedValue(null);
    prisma.providerTokenWallet.updateMany.mockResolvedValue({ count: 0 });
    prisma.$transaction.mockImplementation((cb: (tx: unknown) => unknown) => cb(prisma));
    const service = new JobsService(prisma as unknown as PrismaService, gateway as never);

    await expect(service.award('job-1', { bidId: 'bid-1' })).rejects.toBeInstanceOf(
      BadRequestException,
    );
    expect(prisma.job.update).not.toHaveBeenCalled();
    expect(prisma.bid.update).not.toHaveBeenCalled();
    expect(prisma.contactReveal.create).not.toHaveBeenCalled();
    expect(prisma.conversation.create).not.toHaveBeenCalled();
    expect(gateway.emitJobAwarded).not.toHaveBeenCalled();
  });

  it('award: rejects invalid states with zero side effects — no unlock, no conversation, no emit', async () => {
    const gateway = { emitJobAwarded: vi.fn() };
    const bidRow = { id: 'bid-1', jobId: 'job-1', providerId: 'provider-1', status: 'PENDING' };

    // Unknown job.
    const missingJob = makePrismaMock();
    missingJob.job.findUnique.mockResolvedValue(null);
    const missingJobService = new JobsService(
      missingJob as unknown as PrismaService,
      gateway as unknown as Parameters<typeof JobsService>[1],
    );
    await expect(missingJobService.award('missing', { bidId: 'bid-1' })).rejects.toBeInstanceOf(
      NotFoundException,
    );

    // Re-award of an already awarded job, and a non-pending job.
    for (const status of ['AWARDED', 'CANCELLED']) {
      const prisma = makePrismaMock();
      prisma.job.findUnique.mockResolvedValue(jobRow({ status }));
      const service = new JobsService(
        prisma as unknown as PrismaService,
        gateway as unknown as Parameters<typeof JobsService>[1],
      );
      await expect(service.award('job-1', { bidId: 'bid-1' })).rejects.toBeInstanceOf(
        ConflictException,
      );
      expect(prisma.$transaction).not.toHaveBeenCalled();
      expect(prisma.contactReveal.create).not.toHaveBeenCalled();
      expect(prisma.conversation.create).not.toHaveBeenCalled();
    }

    // Unknown bid, and a bid belonging to another job.
    for (const bid of [null, { ...bidRow, id: 'bid-9', jobId: 'job-2' }]) {
      const prisma = makePrismaMock();
      prisma.job.findUnique.mockResolvedValue(jobRow());
      prisma.bid.findUnique.mockResolvedValue(bid);
      const service = new JobsService(
        prisma as unknown as PrismaService,
        gateway as unknown as Parameters<typeof JobsService>[1],
      );
      await expect(service.award('job-1', { bidId: 'bid-9' })).rejects.toBeInstanceOf(
        NotFoundException,
      );
      expect(prisma.$transaction).not.toHaveBeenCalled();
      expect(prisma.contactReveal.create).not.toHaveBeenCalled();
      expect(prisma.conversation.create).not.toHaveBeenCalled();
    }

    // The bid's provider no longer exists.
    const missingProvider = makePrismaMock();
    missingProvider.job.findUnique.mockResolvedValue(jobRow());
    missingProvider.bid.findUnique.mockResolvedValue(bidRow);
    missingProvider.provider.findUnique.mockResolvedValue(null);
    const missingProviderService = new JobsService(
      missingProvider as unknown as PrismaService,
      gateway as unknown as Parameters<typeof JobsService>[1],
    );
    await expect(
      missingProviderService.award('job-1', { bidId: 'bid-1' }),
    ).rejects.toBeInstanceOf(NotFoundException);

    expect(missingJob.$transaction).not.toHaveBeenCalled();
    expect(missingProvider.$transaction).not.toHaveBeenCalled();
    expect(gateway.emitJobAwarded).not.toHaveBeenCalled();
  });

  it('award: rejects a non-pending job and a bid from another job', async () => {
    const prisma = makePrismaMock();
    prisma.job.findUnique.mockResolvedValue(jobRow({ status: 'CANCELLED' }));
    const service = new JobsService(prisma as unknown as PrismaService);

    await expect(service.award('job-1', { bidId: 'bid-1' })).rejects.toBeInstanceOf(
      ConflictException,
    );

    prisma.job.findUnique.mockResolvedValue(jobRow());
    prisma.bid.findUnique.mockResolvedValue({ id: 'bid-9', jobId: 'job-2', status: 'PENDING' });
    await expect(service.award('job-1', { bidId: 'bid-9' })).rejects.toBeInstanceOf(
      NotFoundException,
    );
  });

  it('cancel and complete: enforce the state guards', async () => {
    const prisma = makePrismaMock();
    prisma.job.findUnique.mockResolvedValue(jobRow());
    prisma.job.update.mockResolvedValue(jobRow({ status: 'CANCELLED' }));
    const service = new JobsService(prisma as unknown as PrismaService);

    const cancelled = await service.cancel('job-1');
    expect(cancelled.status).toBe('CANCELLED');

    await expect(service.complete('job-1')).rejects.toBeInstanceOf(ConflictException);

    prisma.job.findUnique.mockResolvedValue(jobRow({ status: 'AWARDED' }));
    prisma.job.update.mockResolvedValue(jobRow({ status: 'COMPLETED' }));
    const completed = await service.complete('job-1');
    expect(completed.status).toBe('COMPLETED');

    prisma.job.findUnique.mockResolvedValue(jobRow({ status: 'COMPLETED' }));
    await expect(service.cancel('job-1')).rejects.toBeInstanceOf(ConflictException);
  });

  it('remove: rejects deleting a job that is no longer pending', async () => {
    const prisma = makePrismaMock();
    prisma.job.findUnique.mockResolvedValue(jobRow({ status: 'AWARDED' }));
    const service = new JobsService(prisma as unknown as PrismaService);

    await expect(service.remove('job-1', 'user-1')).rejects.toBeInstanceOf(ConflictException);
    expect(prisma.job.delete).not.toHaveBeenCalled();
  });

  it('remove: deletes a pending job, returns the pre-delete snapshot, and emits job.deleted', async () => {
    const prisma = makePrismaMock();
    const gateway = { emitJobDeleted: vi.fn() };
    prisma.job.findUnique.mockResolvedValue(jobRow());
    prisma.job.delete.mockResolvedValue(jobRow());
    const service = new JobsService(
      prisma as unknown as PrismaService,
      gateway as unknown as Parameters<typeof JobsService>[1],
    );

    const deleted = await service.remove('job-1', 'user-1');

    expect(deleted.id).toBe('job-1');
    expect(deleted.status).toBe('PENDING');
    expect(prisma.job.delete).toHaveBeenCalledWith({ where: { id: 'job-1' } });
    expect(gateway.emitJobDeleted).toHaveBeenCalledWith('user-1', deleted);
  });

  it('remove: rejects a missing job without deleting or emitting', async () => {
    const prisma = makePrismaMock();
    const gateway = { emitJobDeleted: vi.fn() };
    prisma.job.findUnique.mockResolvedValue(null);
    const service = new JobsService(
      prisma as unknown as PrismaService,
      gateway as unknown as Parameters<typeof JobsService>[1],
    );

    await expect(service.remove('job-1', 'user-1')).rejects.toBeInstanceOf(NotFoundException);
    expect(prisma.job.delete).not.toHaveBeenCalled();
    expect(gateway.emitJobDeleted).not.toHaveBeenCalled();
  });

  it('remove: rejects a caller who did not post the job, before the pending check', async () => {
    const prisma = makePrismaMock();
    prisma.job.findUnique.mockResolvedValue(jobRow());
    const service = new JobsService(prisma as unknown as PrismaService);

    await expect(service.remove('job-1', 'other-seeker')).rejects.toBeInstanceOf(
      ForbiddenException,
    );
    expect(prisma.job.delete).not.toHaveBeenCalled();

    // Ownership wins even when the job is no longer pending: a
    // non-owner gets a 403, never a 409 that reveals state.
    prisma.job.findUnique.mockResolvedValue(jobRow({ status: 'AWARDED' }));
    await expect(service.remove('job-1', 'other-seeker')).rejects.toBeInstanceOf(
      ForbiddenException,
    );
    expect(prisma.job.delete).not.toHaveBeenCalled();
  });

  it('remove: rejects a missing seekerId without touching the database', async () => {
    const prisma = makePrismaMock();
    const service = new JobsService(prisma as unknown as PrismaService);

    await expect(service.remove('job-1', undefined as unknown as string)).rejects.toBeInstanceOf(
      BadRequestException,
    );
    await expect(service.remove('job-1', '')).rejects.toBeInstanceOf(BadRequestException);
    expect(prisma.job.findUnique).not.toHaveBeenCalled();
    expect(prisma.job.delete).not.toHaveBeenCalled();
  });

  it('job responses: mask the seeker phone on create and findOne', async () => {
    const prisma = makePrismaMock();
    prisma.user.findUnique.mockResolvedValue(seekerUser('seeker'));
    prisma.serviceCategory.findUnique.mockResolvedValue(categoryRow);
    prisma.job.create.mockResolvedValue(jobRow());
    prisma.job.findUnique.mockResolvedValue(jobRow());
    const service = new JobsService(prisma as unknown as PrismaService);

    const created = await service.create({
      seekerId: 'user-1',
      categoryId: 'cat-1',
      title: 'Fix fan',
      latitude: 30.66,
      longitude: 73.65,
      locationName: 'Depalpur',
    });
    expect(created.seeker.phone).toBe(MASKED_PHONE);
    expect(created.seeker.phone).not.toBe('0300-1111111');

    const found = await service.findOne('job-1');
    expect(found.seeker.phone).toBe(MASKED_PHONE);
  });

  it('reveal: charges 1 token once and returns the real phone', async () => {
    const prisma = makePrismaMock();
    prisma.provider.findUnique.mockResolvedValue({ id: 'provider-1', user: { status: 'ACTIVE' } });
    prisma.job.findUnique.mockResolvedValue(jobRow());
    prisma.contactReveal.findUnique.mockResolvedValue(null);
    prisma.contactReveal.count.mockResolvedValue(0);
    prisma.providerTokenWallet.updateMany.mockResolvedValue({ count: 1 });
    prisma.contactReveal.create.mockResolvedValue(revealRow());
    prisma.providerTokenWallet.findUnique.mockResolvedValue({ balance: 39 });
    prisma.$transaction.mockImplementation((cb: (tx: unknown) => unknown) => cb(prisma));
    const service = new JobsService(prisma as unknown as PrismaService);

    const revealed = await service.reveal('job-1', { providerId: 'provider-1' });

    expect(prisma.providerTokenWallet.updateMany).toHaveBeenCalledWith({
      where: { providerId: 'provider-1', balance: { gte: 1 } },
      data: { balance: { decrement: 1 } },
    });
    expect(prisma.contactReveal.create).toHaveBeenCalledWith({
      data: {
        providerId: 'provider-1',
        seekerId: 'user-1',
        jobId: 'job-1',
        tokensCharged: 1,
        expiresAt: expect.any(Date),
      },
    });
    expect(revealed.phone).toBe('0300-1111111');
    expect(revealed.tokensCharged).toBe(1);
    expect(revealed.alreadyRevealed).toBe(false);
    expect(revealed.walletBalance).toBe(39);
  });

  it('reveal: a second reveal for the same pair charges nothing and returns the phone', async () => {
    const prisma = makePrismaMock();
    prisma.provider.findUnique.mockResolvedValue({ id: 'provider-1', user: { status: 'ACTIVE' } });
    prisma.job.findUnique.mockResolvedValue(jobRow());
    prisma.contactReveal.findUnique.mockResolvedValue(revealRow());
    prisma.providerTokenWallet.findUnique.mockResolvedValue({ balance: 39 });
    const service = new JobsService(prisma as unknown as PrismaService);

    const revealed = await service.reveal('job-1', { providerId: 'provider-1' });

    expect(revealed.phone).toBe('0300-1111111');
    expect(revealed.tokensCharged).toBe(0);
    expect(revealed.alreadyRevealed).toBe(true);
    expect(prisma.providerTokenWallet.updateMany).not.toHaveBeenCalled();
    expect(prisma.contactReveal.create).not.toHaveBeenCalled();
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });

  it('reveal: insufficient balance fails cleanly with no charge and no phone', async () => {
    const prisma = makePrismaMock();
    prisma.provider.findUnique.mockResolvedValue({ id: 'provider-1', user: { status: 'ACTIVE' } });
    prisma.job.findUnique.mockResolvedValue(jobRow());
    prisma.contactReveal.findUnique.mockResolvedValue(null);
    prisma.contactReveal.count.mockResolvedValue(0);
    prisma.providerTokenWallet.updateMany.mockResolvedValue({ count: 0 });
    prisma.$transaction.mockImplementation((cb: (tx: unknown) => unknown) => cb(prisma));
    const service = new JobsService(prisma as unknown as PrismaService);

    await expect(service.reveal('job-1', { providerId: 'provider-1' })).rejects.toThrow(
      'Insufficient coins. Revealing a contact costs 1 token.',
    );
    await expect(service.reveal('job-1', { providerId: 'provider-1' })).rejects.toBeInstanceOf(
      BadRequestException,
    );
    expect(prisma.contactReveal.create).not.toHaveBeenCalled();
  });

  it('reveal: unknown job/provider 404s, a full job conflicts, a suspended provider is forbidden', async () => {
    const prisma = makePrismaMock();
    prisma.provider.findUnique.mockResolvedValue(null);
    const service = new JobsService(prisma as unknown as PrismaService);

    await expect(service.reveal('job-1', { providerId: 'missing' })).rejects.toBeInstanceOf(
      NotFoundException,
    );

    prisma.provider.findUnique.mockResolvedValue({ id: 'provider-1', user: { status: 'ACTIVE' } });
    prisma.job.findUnique.mockResolvedValue(null);
    await expect(service.reveal('missing', { providerId: 'provider-1' })).rejects.toBeInstanceOf(
      NotFoundException,
    );

    prisma.provider.findUnique.mockResolvedValue({
      id: 'provider-1',
      user: { status: 'SUSPENDED' },
    });
    prisma.job.findUnique.mockResolvedValue(jobRow());
    await expect(service.reveal('job-1', { providerId: 'provider-1' })).rejects.toBeInstanceOf(
      ForbiddenException,
    );

    prisma.provider.findUnique.mockResolvedValue({ id: 'provider-1', user: { status: 'ACTIVE' } });
    prisma.contactReveal.findUnique.mockResolvedValue(null);
    prisma.contactReveal.count.mockResolvedValue(3);
    prisma.$transaction.mockImplementation((cb: (tx: unknown) => unknown) => cb(prisma));
    await expect(service.reveal('job-1', { providerId: 'provider-1' })).rejects.toBeInstanceOf(
      ConflictException,
    );
    expect(prisma.providerTokenWallet.updateMany).not.toHaveBeenCalled();
  });

  it('deleteJobSchema: seekerId is required and must be a UUID', () => {
    expect(
      deleteJobSchema.safeParse({ seekerId: '11111111-1111-4111-8111-111111111111' }).success,
    ).toBe(true);
    expect(deleteJobSchema.safeParse({}).success).toBe(false);
    expect(deleteJobSchema.safeParse({ seekerId: 'not-a-uuid' }).success).toBe(false);
  });

  it('listJobsSchema: q is trimmed, bounded, and optional', () => {
    const trimmed = listJobsSchema.safeParse({ q: '  fan  ' });
    expect(trimmed.success).toBe(true);
    if (trimmed.success) {
      expect(trimmed.data.q).toBe('fan');
    }
    expect(listJobsSchema.safeParse({ q: 'x'.repeat(201) }).success).toBe(false);
    expect(listJobsSchema.safeParse({}).success).toBe(true);
  });

  it('gates: a suspended seeker cannot update, award, cancel, complete or delete a job', async () => {
    const prisma = makePrismaMock();
    prisma.user.findUnique.mockResolvedValue(
      seekerUser('seeker', {
        suspendedUntil: new Date(Date.now() + 60_000),
      }),
    );
    prisma.job.findUnique.mockResolvedValue(jobRow());
    prisma.bid.findUnique.mockResolvedValue({
      id: 'bid-1',
      jobId: 'job-1',
      providerId: 'provider-1',
      status: 'PENDING',
    });
    prisma.provider.findUnique.mockResolvedValue({ id: 'provider-1', userId: 'user-provider-1' });
    const service = new JobsService(prisma as unknown as PrismaService);

    await expect(service.update('job-1', { title: 'New' })).rejects.toBeInstanceOf(
      ForbiddenException,
    );
    await expect(service.award('job-1', { bidId: 'bid-1' })).rejects.toBeInstanceOf(
      ForbiddenException,
    );
    await expect(service.cancel('job-1')).rejects.toBeInstanceOf(ForbiddenException);
    await expect(service.remove('job-1', 'user-1')).rejects.toBeInstanceOf(ForbiddenException);
    await expect(service.complete('job-1')).rejects.toBeInstanceOf(ForbiddenException);
    expect(prisma.job.update).not.toHaveBeenCalled();
    expect(prisma.job.delete).not.toHaveBeenCalled();
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });

  it('reveal: writes expiresAt from the configured visibility, and a second reveal while active is free', async () => {
    const prisma = makePrismaMock();
    const before = Date.now();
    prisma.platformSettings.findUnique.mockResolvedValue({
      suspensionDurationDays: 7,
      contactVisibilityDays: 5,
      updatedAt: new Date(),
      updatedBy: 'admin-1',
    });
    prisma.provider.findUnique.mockResolvedValue({ id: 'provider-1', user: { status: 'ACTIVE' } });
    prisma.job.findUnique.mockResolvedValue(jobRow());
    prisma.contactReveal.findUnique.mockResolvedValue(null);
    prisma.contactReveal.count.mockResolvedValue(0);
    prisma.providerTokenWallet.updateMany.mockResolvedValue({ count: 1 });
    prisma.contactReveal.create.mockImplementation(
      async ({ data }: { data: Record<string, unknown> }) => revealRow({ ...data }),
    );
    prisma.providerTokenWallet.findUnique.mockResolvedValue({ balance: 39 });
    prisma.$transaction.mockImplementation((cb: (tx: unknown) => unknown) => cb(prisma));
    const service = new JobsService(prisma as unknown as PrismaService);

    const revealed = await service.reveal('job-1', { providerId: 'provider-1' });

    expect(revealed.alreadyRevealed).toBe(false);
    expect(revealed.tokensCharged).toBe(1);
    expect(revealed.expiresAt).not.toBeNull();
    const expiresAt = (revealed.expiresAt as Date).getTime();
    expect(expiresAt - before).toBeGreaterThanOrEqual(5 * 24 * 60 * 60 * 1000 - 5000);
    expect(expiresAt - before).toBeLessThanOrEqual(5 * 24 * 60 * 60 * 1000 + 5000);
    // The cap counts only ACTIVE reveals for the job.
    expect(prisma.contactReveal.count).toHaveBeenCalledWith({
      where: {
        jobId: 'job-1',
        OR: [{ expiresAt: null }, { expiresAt: { gt: expect.any(Date) } }],
      },
    });
  });

  it('reveal: an expired pair is charged again and the SAME row is updated, never duplicated', async () => {
    const prisma = makePrismaMock();
    const expired = revealRow({ expiresAt: new Date(Date.now() - 1000) });
    prisma.provider.findUnique.mockResolvedValue({ id: 'provider-1', user: { status: 'ACTIVE' } });
    prisma.job.findUnique.mockResolvedValue(jobRow());
    prisma.contactReveal.findUnique.mockResolvedValue(expired);
    prisma.contactReveal.count.mockResolvedValue(0);
    prisma.providerTokenWallet.updateMany.mockResolvedValue({ count: 1 });
    prisma.contactReveal.update.mockImplementation(
      async ({ data }: { data: Record<string, unknown> }) => revealRow({ ...data, id: 'reveal-1' }),
    );
    prisma.providerTokenWallet.findUnique.mockResolvedValue({ balance: 39 });
    prisma.$transaction.mockImplementation((cb: (tx: unknown) => unknown) => cb(prisma));
    const service = new JobsService(prisma as unknown as PrismaService);

    const revealed = await service.reveal('job-1', { providerId: 'provider-1' });

    expect(revealed.alreadyRevealed).toBe(false);
    expect(revealed.tokensCharged).toBe(1);
    expect(revealed.id).toBe('reveal-1');
    expect(revealed.expiresAt).not.toBeNull();
    expect((revealed.expiresAt as Date).getTime()).toBeGreaterThan(Date.now());
    expect(prisma.contactReveal.create).not.toHaveBeenCalled();
    expect(prisma.contactReveal.update).toHaveBeenCalledWith({
      where: {
        seekerId_providerId: { seekerId: 'user-1', providerId: 'provider-1' },
      },
      data: {
        expiresAt: expect.any(Date),
        jobId: 'job-1',
        tokensCharged: 1,
      },
    });
  });

  it('reveal: a grandfathered (NULL expiry) pair is free, and an expired pair does not consume a cap slot', async () => {
    const prisma = makePrismaMock();
    prisma.provider.findUnique.mockResolvedValue({ id: 'provider-1', user: { status: 'ACTIVE' } });
    prisma.job.findUnique.mockResolvedValue(jobRow());
    // NULL expiresAt: free, no transaction at all.
    prisma.contactReveal.findUnique.mockResolvedValue(revealRow({ expiresAt: null }));
    prisma.providerTokenWallet.findUnique.mockResolvedValue({ balance: 39 });
    const service = new JobsService(prisma as unknown as PrismaService);

    const free = await service.reveal('job-1', { providerId: 'provider-1' });
    expect(free.alreadyRevealed).toBe(true);
    expect(free.tokensCharged).toBe(0);
    expect(free.expiresAt).toBeNull();
    expect(prisma.$transaction).not.toHaveBeenCalled();

    // Expired pair on a job whose cap count returns 3 ACTIVE
    // reveals would conflict — but the count query itself only
    // counts active rows, so expired rows never fill the cap.
    // Here the count is 3 active: the re-reveal conflicts.
    prisma.contactReveal.findUnique.mockResolvedValue(
      revealRow({ expiresAt: new Date(Date.now() - 1000) }),
    );
    prisma.contactReveal.count.mockResolvedValue(3);
    prisma.$transaction.mockImplementation((cb: (tx: unknown) => unknown) => cb(prisma));
    await expect(service.reveal('job-1', { providerId: 'provider-1' })).rejects.toBeInstanceOf(
      ConflictException,
    );
    expect(prisma.providerTokenWallet.updateMany).not.toHaveBeenCalled();
  });

  it('award: an existing expired reveal row is re-charged 1 coin and refreshed, never duplicated', async () => {
    const prisma = makePrismaMock();
    const gateway = { emitJobAwarded: vi.fn() };
    prisma.job.findUnique.mockResolvedValue(jobRow());
    prisma.bid.findUnique.mockResolvedValue({
      id: 'bid-1',
      jobId: 'job-1',
      providerId: 'provider-1',
      status: 'PENDING',
    });
    prisma.provider.findUnique.mockResolvedValue({ id: 'provider-1', userId: 'user-provider-1' });
    prisma.contactReveal.findUnique.mockResolvedValue(
      revealRow({ expiresAt: new Date(Date.now() - 1000) }),
    );
    prisma.providerTokenWallet.updateMany.mockResolvedValue({ count: 1 });
    prisma.conversation.findUnique.mockResolvedValue(null);
    prisma.conversation.create.mockResolvedValue({ id: 'conversation-1', jobId: 'job-1' });
    prisma.job.update.mockResolvedValue(jobRow({ status: 'AWARDED' }));
    prisma.bid.update.mockResolvedValue({ id: 'bid-1', status: 'ACCEPTED' });
    prisma.bid.updateMany.mockResolvedValue({ count: 0 });
    prisma.$transaction.mockImplementation((cb: (tx: unknown) => unknown) => cb(prisma));
    const service = new JobsService(
      prisma as unknown as PrismaService,
      gateway as unknown as Parameters<typeof JobsService>[1],
    );

    const awarded = await service.award('job-1', { bidId: 'bid-1' });

    expect(awarded.status).toBe('AWARDED');
    expect(prisma.contactReveal.create).not.toHaveBeenCalled();
    expect(prisma.contactReveal.update).toHaveBeenCalledWith({
      where: { seekerId_providerId: { seekerId: 'user-1', providerId: 'provider-1' } },
      data: { expiresAt: expect.any(Date), jobId: null, tokensCharged: 1 },
    });
    expect(prisma.providerTokenWallet.updateMany).toHaveBeenCalledWith({
      where: { providerId: 'provider-1', balance: { gte: 1 } },
      data: { balance: { decrement: 1 } },
    });
  });
});
