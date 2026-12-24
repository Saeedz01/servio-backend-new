import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  Logger,
  NotFoundException,
  Optional,
  type OnModuleDestroy,
  type OnModuleInit,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../../prisma/prisma.service.js';
import {
  REAL_COORDINATES_MESSAGE,
  isRealCoordinatePair,
  isValidOptionalCoordinatePair,
} from '../../common/field-schemas.js';
import { maskContacts } from '../../common/contact-screening.js';
import type { AuthUser } from '../../common/auth/auth-user.js';
import { ServioGateway } from '../../realtime/servio.gateway.js';
import { SettingsService } from '../settings/settings.service.js';
import { SuspensionService } from '../users/suspension.service.js';
import { WalletsService } from '../wallets/wallets.service.js';
import { leadFeeFor } from '../wallets/pricing.js';
import type { CreateJobDto } from './dto/create-job.dto.js';
import type { UpdateJobDto } from './dto/update-job.dto.js';
import type { ListJobsQuery } from './dto/list-jobs.dto.js';
import type { AwardJobDto } from './dto/award-job.dto.js';
import type { RecommendProvidersQuery } from './dto/recommend-providers.dto.js';
import { toJobEntity, type JobEntity } from './entities/job.entity.js';
import { isBidContactUnlocked } from './entities/bid.entity.js';

// Job lifecycle and the coin rules around it:
//  - Posting is free for seekers. The bid fee providers will pay is
//    fixed at posting from the budget (pricing.ts) and stored on the job.
//  - A job is open for bids until it is awarded, cancelled, deleted
//    or expires (jobExpiryDays). At most maxBidsPerJob live bids.
//  - Cancel / delete / expiry with no award refunds every pending
//    bid's fee. A withdrawn bid, or one that lost to another bid, is
//    not refunded: the provider got a real lead.
//  - The seeker controls contact: awarding a bid, or "share my number"
//    with a bidder, unlocks both phones for that pair. Providers can
//    never buy a number on their own.

const jobInclude = {
  seeker: { select: { id: true, name: true, phone: true } },
  category: { select: { id: true, slug: true, name: true } },
} as const;

const LIVE_BID_STATUSES = ['PENDING', 'ACCEPTED'] as const;
const EXPIRY_SWEEP_MS = 5 * 60_000;

type Tx = Prisma.TransactionClient;

@Injectable()
export class JobsService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(JobsService.name);
  private readonly suspension: SuspensionService;
  private readonly settings: SettingsService;
  private readonly wallets: WalletsService;
  private sweepTimer?: NodeJS.Timeout;

  constructor(
    private readonly prisma: PrismaService,
    @Optional() private readonly gateway?: ServioGateway,
    @Optional() suspension?: SuspensionService,
    @Optional() settings?: SettingsService,
    @Optional() wallets?: WalletsService,
  ) {
    this.settings = settings ?? new SettingsService(prisma);
    this.suspension = suspension ?? new SuspensionService(prisma, this.settings);
    this.wallets = wallets ?? new WalletsService(prisma, this.settings);
  }

  onModuleInit(): void {
    if (process.env.VITEST || process.env.JOB_EXPIRY_SWEEP === 'off') return;
    this.sweepTimer = setInterval(() => {
      this.expireDueJobs().catch((error) => this.logger.error(`Expiry sweep failed: ${String(error)}`));
    }, EXPIRY_SWEEP_MS);
    this.sweepTimer.unref();
  }

  onModuleDestroy(): void {
    if (this.sweepTimer) clearInterval(this.sweepTimer);
  }

  private async gateSeeker(seekerId: string): Promise<void> {
    const seeker = await this.prisma.user.findUnique({ where: { id: seekerId }, include: { role: true } });
    if (!seeker) throw new NotFoundException('User not found.');
    const current = await this.suspension.applyExpiryReset(seeker);
    this.suspension.assertNotSuspended(current, seeker.role.role);
  }

  /** Row lock on the job for the rest of the transaction. */
  private async lockJob(tx: Tx, id: string) {
    await tx.$queryRaw`SELECT "id" FROM "jobs" WHERE "id" = ${id}::uuid FOR UPDATE`;
    const job = await tx.job.findUnique({ where: { id }, include: jobInclude });
    if (!job) throw new NotFoundException('Job not found.');
    return job;
  }

  private assertOwner(job: { seekerId: string }, actor: AuthUser, action: string) {
    if (actor.role !== 'admin' && job.seekerId !== actor.id) {
      throw new ForbiddenException(`Only the seeker who posted this job can ${action} it.`);
    }
  }

  // ---------------------------------------------------------------- create

  async create(dto: CreateJobDto): Promise<JobEntity> {
    if (!isRealCoordinatePair(dto.latitude, dto.longitude)) {
      throw new BadRequestException(REAL_COORDINATES_MESSAGE);
    }
    const seeker = await this.prisma.user.findUnique({ where: { id: dto.seekerId }, include: { role: true } });
    if (!seeker) throw new NotFoundException('User not found.');
    if (seeker.role.role !== 'seeker') throw new ForbiddenException('Only seekers can post jobs.');
    const currentSeeker = await this.suspension.applyExpiryReset(seeker);
    this.suspension.assertNotSuspended(currentSeeker, seeker.role.role);

    const category = await this.prisma.serviceCategory.findUnique({ where: { id: dto.categoryId } });
    if (!category || !category.isActive) throw new NotFoundException('Service category not found.');

    const settings = await this.settings.getSettings();
    const leadFeeCoins = leadFeeFor({
      budgetMin: dto.budgetMin,
      budgetMax: dto.budgetMax,
      categoryFee: category.leadFeeCoins,
      tiers: settings.leadFeeTiers,
    });
    const job = await this.prisma.job.create({
      data: {
        seekerId: dto.seekerId,
        categoryId: dto.categoryId,
        // Contact details are masked in every free-text field.
        title: maskContacts(dto.title),
        description: maskContacts(dto.description ?? ''),
        originalText: maskContacts(dto.originalText ?? ''),
        address: maskContacts(dto.address ?? ''),
        latitude: dto.latitude,
        longitude: dto.longitude,
        locationName: dto.locationName?.trim() ?? '',
        requestedAt: dto.requestedAt,
        budgetMin: dto.budgetMin ?? null,
        budgetMax: dto.budgetMax ?? null,
        urgency: dto.urgency ?? 'FLEXIBLE',
        preferredDate: dto.preferredDate ?? null,
        timeSlot: dto.timeSlot ?? null,
        source: dto.source ?? 'TEXT',
        leadFeeCoins,
        expiresAt: new Date(Date.now() + settings.jobExpiryDays * 24 * 60 * 60 * 1000),
      },
      include: jobInclude,
    });
    const entity = toJobEntity(job, { bidCount: 0, maxBids: settings.maxBidsPerJob });
    this.gateway?.emitJobPosted(job.categoryId, entity);
    return entity;
  }

  // ------------------------------------------------------------------ read

  async findAll(query: ListJobsQuery, actor: AuthUser): Promise<JobEntity[]> {
    const page = { take: query.limit, skip: query.offset };
    const q = query.q?.trim();
    const textFilter: Prisma.JobWhereInput = q
      ? {
          OR: [
            { title: { contains: q, mode: 'insensitive' } },
            { description: { contains: q, mode: 'insensitive' } },
          ],
        }
      : {};
    const { maxBidsPerJob } = await this.settings.getSettings();

    if (actor.role === 'provider') {
      return this.findForProvider(actor, query, textFilter, page, maxBidsPerJob);
    }
    const where: Prisma.JobWhereInput = {
      ...(actor.role === 'seeker' ? { seekerId: actor.id } : query.seekerId ? { seekerId: query.seekerId } : {}),
      ...(query.categoryId ? { categoryId: query.categoryId } : {}),
      ...(query.status ? { status: query.status } : {}),
      ...textFilter,
    };
    const jobs = await this.prisma.job.findMany({ where, include: jobInclude, orderBy: { createdAt: 'desc' }, ...page });
    const counts = await this.liveBidCounts(jobs.map((j) => j.id));
    return jobs.map((job) => toJobEntity(job, { bidCount: counts.get(job.id) ?? 0, maxBids: maxBidsPerJob }));
  }

  // A provider sees open jobs in the categories they offer, plus every
  // job they have bid on (any status), with their own bid attached.
  private async findForProvider(
    actor: AuthUser,
    query: ListJobsQuery,
    textFilter: Prisma.JobWhereInput,
    page: { take: number; skip: number },
    maxBids: number,
  ): Promise<JobEntity[]> {
    const providerId = actor.providerId!;
    if (actor.status !== 'ACTIVE') return [];
    const myBids = await this.prisma.bid.findMany({
      where: { providerId },
      select: { id: true, jobId: true, status: true, price: true, contactSharedAt: true },
    });
    const bidByJob = new Map(myBids.map((b) => [b.jobId, b]));
    let where: Prisma.JobWhereInput;
    if (query.status && query.status !== 'PENDING') {
      // History: only jobs this provider bid on.
      where = { id: { in: [...bidByJob.keys()] }, status: query.status };
    } else {
      const offered = await this.offeredCategories(providerId);
      if (offered.length === 0 || (query.categoryId && !offered.includes(query.categoryId))) return [];
      where = {
        status: 'PENDING',
        OR: [{ expiresAt: null }, { expiresAt: { gt: new Date() } }],
        categoryId: query.categoryId ?? { in: offered },
      };
    }
    const jobs = await this.prisma.job.findMany({
      where: { AND: [where, textFilter] },
      include: jobInclude,
      orderBy: { createdAt: 'desc' },
      ...page,
    });
    const counts = await this.liveBidCounts(jobs.map((j) => j.id));
    return jobs.map((job) => {
      const bid = bidByJob.get(job.id);
      const unlocked = bid ? isBidContactUnlocked(bid) : false;
      return toJobEntity(job, {
        showSeekerPhone: unlocked,
        bidCount: counts.get(job.id) ?? 0,
        maxBids,
        myBid: bid ? { id: bid.id, status: bid.status, price: bid.price, contactUnlocked: unlocked } : null,
      });
    });
  }

  async offeredCategories(providerId: string): Promise<string[]> {
    const rows = await this.prisma.providerService.findMany({ where: { providerId }, select: { categoryId: true } });
    let offered = [...new Set(rows.map((r) => r.categoryId))];
    if (offered.length === 0) {
      const services = await this.prisma.service.findMany({ where: { providerId }, select: { categoryId: true } });
      offered = [...new Set(services.map((s) => s.categoryId))];
    }
    return offered;
  }

  private async liveBidCounts(jobIds: string[]): Promise<Map<string, number>> {
    if (jobIds.length === 0) return new Map();
    const grouped = await this.prisma.bid.groupBy({
      by: ['jobId'],
      where: { jobId: { in: jobIds }, status: { in: [...LIVE_BID_STATUSES] } },
      _count: { _all: true },
    });
    return new Map(grouped.map((g) => [g.jobId, g._count._all]));
  }

  async findOne(id: string, actor?: AuthUser): Promise<JobEntity> {
    const job = await this.prisma.job.findUnique({ where: { id }, include: jobInclude });
    if (!job) throw new NotFoundException('Job not found.');
    const { maxBidsPerJob } = await this.settings.getSettings();
    const bidCount = (await this.liveBidCounts([id])).get(id) ?? 0;
    if (!actor || actor.role === 'admin' || actor.id === job.seekerId) {
      return toJobEntity(job, { bidCount, maxBids: maxBidsPerJob });
    }
    if (actor.role === 'provider' && actor.providerId) {
      const bid = await this.prisma.bid.findUnique({
        where: { providerId_jobId: { providerId: actor.providerId, jobId: id } },
      });
      if (bid || job.status === 'PENDING') {
        const unlocked = bid ? isBidContactUnlocked(bid) : false;
        return toJobEntity(job, {
          showSeekerPhone: unlocked,
          bidCount,
          maxBids: maxBidsPerJob,
          myBid: bid ? { id: bid.id, status: bid.status, price: bid.price, contactUnlocked: unlocked } : null,
        });
      }
    }
    throw new NotFoundException('Job not found.');
  }

  // ----------------------------------------------------------------- edit

  async update(id: string, dto: UpdateJobDto, actor: AuthUser): Promise<JobEntity> {
    if (!isValidOptionalCoordinatePair(dto.latitude, dto.longitude)) {
      throw new BadRequestException(REAL_COORDINATES_MESSAGE);
    }
    const existing = await this.prisma.job.findUnique({ where: { id } });
    if (!existing) throw new NotFoundException('Job not found.');
    this.assertOwner(existing, actor, 'edit');
    await this.gateSeeker(existing.seekerId);
    if (existing.status !== 'PENDING') throw new ConflictException('Only an open job can be edited.');
    const data: Prisma.JobUpdateInput = {
      ...(dto.title !== undefined ? { title: maskContacts(dto.title) } : {}),
      ...(dto.description !== undefined ? { description: maskContacts(dto.description) } : {}),
      ...(dto.originalText !== undefined ? { originalText: maskContacts(dto.originalText) } : {}),
      ...(dto.address !== undefined ? { address: maskContacts(dto.address) } : {}),
      ...(dto.latitude !== undefined ? { latitude: dto.latitude, longitude: dto.longitude } : {}),
      ...(dto.locationName !== undefined ? { locationName: dto.locationName.trim() } : {}),
      ...(dto.requestedAt !== undefined ? { requestedAt: dto.requestedAt } : {}),
      ...(dto.urgency !== undefined ? { urgency: dto.urgency } : {}),
      ...(dto.preferredDate !== undefined ? { preferredDate: dto.preferredDate } : {}),
      ...(dto.timeSlot !== undefined ? { timeSlot: dto.timeSlot } : {}),
    };
    const job = await this.prisma.job.update({ where: { id }, data, include: jobInclude });
    return toJobEntity(job);
  }

  // ------------------------------------------------- close without award

  /** Seeker cancels an open job: every pending bid's fee is refunded. */
  async cancel(id: string, actor: AuthUser): Promise<JobEntity> {
    const job = await this.closeWithRefunds(id, actor, 'CANCELLED', 'Job cancelled by the customer');
    return toJobEntity(job);
  }

  /** Delete an open job. Fees are refunded first; the ledger keeps the history. */
  async remove(id: string, actor: AuthUser): Promise<JobEntity> {
    const closed = await this.closeWithRefunds(id, actor, 'CANCELLED', 'Job deleted by the customer');
    await this.prisma.job.delete({ where: { id } });
    const entity = toJobEntity(closed);
    this.gateway?.emitJobDeleted(closed.seekerId, entity);
    return entity;
  }

  private async closeWithRefunds(
    id: string,
    actor: AuthUser,
    status: 'CANCELLED' | 'EXPIRED',
    note: string,
  ) {
    const existing = await this.prisma.job.findUnique({ where: { id } });
    if (!existing) throw new NotFoundException('Job not found.');
    this.assertOwner(existing, actor, status === 'CANCELLED' ? 'cancel' : 'close');
    if (actor.role !== 'admin') await this.gateSeeker(existing.seekerId);
    return this.prisma.$transaction(async (tx) => {
      const job = await this.lockJob(tx, id);
      if (job.status !== 'PENDING') throw new ConflictException('Only an open job can be cancelled or deleted.');
      await this.refundPendingBids(tx, id, note, actor.role === 'admin' ? actor.id : null);
      return tx.job.update({ where: { id }, data: { status }, include: jobInclude });
    });
  }

  private async refundPendingBids(tx: Tx, jobId: string, note: string, createdById: string | null) {
    const bids = await tx.bid.findMany({ where: { jobId, status: 'PENDING' } });
    for (const bid of bids) {
      await this.wallets.refundBidFee(tx, bid, note, createdById);
    }
    await tx.bid.updateMany({ where: { jobId, status: 'PENDING' }, data: { status: 'REJECTED' } });
    return bids.length;
  }

  /** Expires open jobs past expiresAt and refunds their pending bids. */
  async expireDueJobs(now = new Date()): Promise<number> {
    const due = await this.prisma.job.findMany({
      where: { status: 'PENDING', expiresAt: { lte: now } },
      select: { id: true },
      take: 200,
    });
    let expired = 0;
    for (const { id } of due) {
      await this.prisma.$transaction(async (tx) => {
        const job = await this.lockJob(tx, id);
        if (job.status !== 'PENDING') return;
        await this.refundPendingBids(tx, id, 'Job expired with no hire', null);
        await tx.job.update({ where: { id }, data: { status: 'EXPIRED' } });
        expired += 1;
      });
    }
    if (expired) this.logger.log(`Expired ${expired} job(s) and refunded their pending bids.`);
    return expired;
  }

  // ----------------------------------------------------------- award etc.

  // Seeker picks a bid. In one transaction, under a row lock on the job:
  // the job is AWARDED, the bid ACCEPTED, the other pending bids
  // REJECTED (no refund: they had a fair chance), both phones unlock
  // for the pair (no extra charge: the provider paid to bid), and the
  // job's chat opens.
  async award(id: string, dto: AwardJobDto, actor: AuthUser): Promise<JobEntity> {
    const existing = await this.prisma.job.findUnique({ where: { id } });
    if (!existing) throw new NotFoundException('Job not found.');
    // Only the customer hires; not even an admin can pick for them.
    if (existing.seekerId !== actor.id) throw new ForbiddenException('Only the customer can choose a provider.');
    await this.gateSeeker(existing.seekerId);
    const { awarded, providerUserId } = await this.prisma.$transaction(async (tx) => {
      const job = await this.lockJob(tx, id);
      if (job.status !== 'PENDING') throw new ConflictException('This job is no longer open.');
      const bid = await tx.bid.findUnique({
        where: { id: dto.bidId },
        include: { provider: { select: { userId: true } } },
      });
      if (!bid || bid.jobId !== id) throw new NotFoundException('Bid not found on this job.');
      if (bid.status !== 'PENDING') throw new ConflictException('This bid is no longer available.');
      await this.unlockPair(tx, job.seekerId, bid.providerId, id);
      await tx.bid.update({ where: { id: bid.id }, data: { status: 'ACCEPTED' } });
      await tx.bid.updateMany({
        where: { jobId: id, status: 'PENDING', id: { not: bid.id } },
        data: { status: 'REJECTED' },
      });
      const conversation = await tx.conversation.findUnique({ where: { jobId: id } });
      if (!conversation) {
        await tx.conversation.create({
          data: { bookingId: null, jobId: id, seekerId: job.seekerId, providerId: bid.providerId },
        });
      }
      const updated = await tx.job.update({ where: { id }, data: { status: 'AWARDED' }, include: jobInclude });
      return { awarded: updated, providerUserId: bid.provider.userId };
    });
    const entity = toJobEntity(awarded);
    this.gateway?.emitJobAwarded(awarded.seekerId, providerUserId, entity);
    return entity;
  }

  /**
   * Seeker shares their number with one bidder before deciding (e.g. to
   * talk on the phone). Free for both; both phones unlock for the pair.
   */
  async shareContact(id: string, bidId: string, actor: AuthUser) {
    const job = await this.prisma.job.findUnique({ where: { id } });
    if (!job) throw new NotFoundException('Job not found.');
    if (job.seekerId !== actor.id) throw new ForbiddenException('Only the customer can share their number.');
    await this.gateSeeker(job.seekerId);
    if (job.status !== 'PENDING' && job.status !== 'AWARDED') {
      throw new ConflictException('This job is closed.');
    }
    const bid = await this.prisma.bid.findUnique({
      where: { id: bidId },
      include: { provider: { select: { userId: true, user: { select: { name: true, phone: true } } } } },
    });
    if (!bid || bid.jobId !== id) throw new NotFoundException('Bid not found on this job.');
    if (bid.status !== 'PENDING' && bid.status !== 'ACCEPTED') {
      throw new ConflictException('This bid is no longer active.');
    }
    await this.prisma.$transaction(async (tx) => {
      await tx.bid.update({ where: { id: bidId }, data: { contactSharedAt: bid.contactSharedAt ?? new Date() } });
      await this.unlockPair(tx, job.seekerId, bid.providerId, id);
    });
    this.gateway?.emitContactShared(bid.provider.userId, { jobId: id, bidId });
    return { bidId, contactUnlocked: true, providerName: bid.provider.user.name, providerPhone: bid.provider.user.phone };
  }

  // Pair visibility lives on the (seeker, provider) ContactReveal row,
  // which the chat and booking screens already read. Never charged here.
  private async unlockPair(tx: Tx, seekerId: string, providerId: string, jobId: string) {
    const { contactVisibilityDays } = await this.settings.getSettings(tx);
    const expiresAt = new Date(Date.now() + contactVisibilityDays * 24 * 60 * 60 * 1000);
    await tx.contactReveal.upsert({
      where: { seekerId_providerId: { seekerId, providerId } },
      update: { expiresAt, jobId },
      create: { seekerId, providerId, jobId, tokensCharged: 0, expiresAt },
    });
  }

  async complete(id: string, actor: AuthUser): Promise<JobEntity> {
    const existing = await this.prisma.job.findUnique({ where: { id } });
    if (!existing) throw new NotFoundException('Job not found.');
    this.assertOwner(existing, actor, 'complete');
    await this.gateSeeker(existing.seekerId);
    const done = await this.prisma.job.updateMany({ where: { id, status: 'AWARDED' }, data: { status: 'COMPLETED' } });
    if (done.count !== 1) throw new ConflictException('Only a hired job can be marked done.');
    return toJobEntity(await this.prisma.job.findUniqueOrThrow({ where: { id }, include: jobInclude }));
  }

  // ------------------------------------------------------ recommendations

  /**
   * Up to `limit` active providers offering the category, nearest first
   * within the radius, with rating. Phones are never included.
   */
  async recommendProviders(query: RecommendProvidersQuery) {
    const rows = await this.prisma.provider.findMany({
      where: {
        user: { status: 'ACTIVE' },
        OR: [
          { providerServices: { some: { categoryId: query.categoryId } } },
          { services: { some: { categoryId: query.categoryId, status: 'ACTIVE' } } },
        ],
      },
      select: {
        id: true,
        userId: true,
        profilePic: true,
        about: true,
        lat: true,
        lng: true,
        locationName: true,
        visitCharges: true,
        priceMin: true,
        priceMax: true,
        user: { select: { name: true } },
        providerServices: { where: { categoryId: query.categoryId }, select: { experience: true } },
        services: {
          where: { categoryId: query.categoryId, status: 'ACTIVE' },
          select: { id: true, title: true, priceAmount: true },
          take: 1,
        },
      },
      take: 500,
    });
    const ratings = await this.prisma.review.groupBy({
      by: ['providerId'],
      where: { providerId: { in: rows.map((r) => r.id) } },
      _avg: { ratingStar: true },
      _count: { _all: true },
    });
    const ratingBy = new Map(ratings.map((r) => [r.providerId, r]));
    const ranked = rows
      .map((p) => {
        const hasLocation = isRealCoordinatePair(p.lat, p.lng);
        const distanceKm = hasLocation ? haversineKm(query.lat, query.lng, p.lat, p.lng) : null;
        const rating = ratingBy.get(p.id);
        return {
          providerId: p.id,
          userId: p.userId,
          name: p.user.name,
          profilePic: p.profilePic,
          about: maskContacts(p.about),
          locationName: p.locationName,
          distanceKm: distanceKm === null ? null : Math.round(distanceKm * 10) / 10,
          rating: rating?._avg.ratingStar ? Math.round(rating._avg.ratingStar * 10) / 10 : null,
          reviewCount: rating?._count._all ?? 0,
          experienceYears: p.providerServices[0]?.experience ?? 0,
          visitCharges: p.visitCharges,
          priceMin: p.priceMin,
          priceMax: p.priceMax,
          serviceId: p.services[0]?.id ?? null,
          serviceTitle: p.services[0]?.title ?? null,
        };
      })
      .filter((p) => p.distanceKm !== null && p.distanceKm <= query.radiusKm)
      .sort((a, b) => score(b) - score(a));
    return ranked.slice(0, query.limit);
  }
}

// Nearer is better; good ratings with real review counts lift a provider.
function score(p: { distanceKm: number | null; rating: number | null; reviewCount: number; experienceYears: number }) {
  const distance = p.distanceKm ?? 50;
  const rating = p.rating ?? 3.5;
  const confidence = Math.min(p.reviewCount, 20) / 20;
  return -distance * 0.6 + (rating - 3.5) * 2 * (0.5 + confidence) + Math.min(p.experienceYears, 15) * 0.1;
}

function haversineKm(lat1: number, lng1: number, lat2: number, lng2: number): number {
  const toRad = (d: number) => (d * Math.PI) / 180;
  const dLat = toRad(lat2 - lat1);
  const dLng = toRad(lng2 - lng1);
  const a = Math.sin(dLat / 2) ** 2 + Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLng / 2) ** 2;
  return 6371 * 2 * Math.asin(Math.sqrt(a));
}
