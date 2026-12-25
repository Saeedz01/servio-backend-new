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
import { ContactGuardService } from '../contact-guard/contact-guard.service.js';
import { activeContactPairs } from './contact-window.js';
import { MatchingService } from '../matching/matching.service.js';
import { JobAlertsService } from '../matching/job-alerts.service.js';
import { PushService } from '../push/push.service.js';
import { hired as hiredAlert } from '../push/push-messages.js';
import { boundingBox, haversineKm } from '../matching/geo.js';
import { providerScore } from '../matching/provider-score.js';

// Job lifecycle and the coin rules around it:
//  - Posting is free for seekers. The bid fee providers will pay is
//    fixed at posting from the budget (pricing.ts) and stored on the job.
//  - A job is open for bids until it is awarded, cancelled, deleted
//    or expires (jobExpiryDays). At most maxBidsPerJob live bids.
//  - An offer HOLDS the job's fee (bids.service). Hiring takes the
//    hired offer's hold; every other way an offer ends (lost to another
//    offer, withdrawn, job cancelled, deleted or expired) gives it back.
//  - Numbers are shown only after hire: hiring unlocks both phones for
//    the pair (for contactVisibilityDays). Before that the two sides
//    talk in the app's chat (capped, no contact details). Providers see
//    only the area and a rough pin before hire, never the address.
//  - Job text may not carry contact details (contact-guard).

const jobInclude = {
  seeker: { select: { id: true, name: true, phone: true } },
  category: { select: { id: true, slug: true, name: true } },
} as const;

const LIVE_BID_STATUSES = ['PENDING', 'ACCEPTED'] as const;
const EXPIRY_SWEEP_MS = 5 * 60_000;
/** Open jobs read for one provider feed before sorting by distance and urgency. */
const FEED_WINDOW = 300;
const URGENCY_WEIGHT: Record<string, number> = { NOW: 6, TODAY: 4, THIS_WEEK: 1.5, FLEXIBLE: 0 };

/** Provider feed order: near and urgent first, newer before older. */
function feedRank(r: { job: { urgency: string; createdAt: Date }; distanceKm: number | null }): number {
  const hours = (Date.now() - r.job.createdAt.getTime()) / 3_600_000;
  return -(r.distanceKm ?? 10) * 0.4 + (URGENCY_WEIGHT[r.job.urgency] ?? 0) - Math.min(hours, 72) * 0.08;
}

type Tx = Prisma.TransactionClient;

@Injectable()
export class JobsService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(JobsService.name);
  private readonly suspension: SuspensionService;
  private readonly settings: SettingsService;
  private readonly wallets: WalletsService;
  private readonly guard: ContactGuardService;
  private sweepTimer?: NodeJS.Timeout;

  constructor(
    private readonly prisma: PrismaService,
    @Optional() private readonly gateway?: ServioGateway,
    @Optional() suspension?: SuspensionService,
    @Optional() settings?: SettingsService,
    @Optional() wallets?: WalletsService,
    @Optional() guard?: ContactGuardService,
    @Optional() private readonly alerts?: JobAlertsService,
    @Optional() private readonly push?: PushService,
  ) {
    this.guard = guard ?? new ContactGuardService(prisma);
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
    await this.guard.check([dto.title, dto.description, dto.originalText], { userId: dto.seekerId, context: 'job' });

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
    // Providers get the area only, never the address; only those the job reaches.
    const forProviders = toJobEntity(job, { bidCount: 0, maxBids: settings.maxBidsPerJob, exactPlace: false });
    if (this.alerts) {
      void this.alerts.jobPosted(job.id, forProviders).catch((error) => this.logger.warn(`Job alerts failed: ${String(error)}`));
    } else {
      this.gateway?.emitJobPosted(job.categoryId, forProviders);
    }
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
    const fresh = await this.newOfferCounts(jobs);
    return jobs.map((job) =>
      toJobEntity(job, { bidCount: counts.get(job.id) ?? 0, maxBids: maxBidsPerJob, newOfferCount: fresh.get(job.id) ?? 0 }),
    );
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
      select: { id: true, jobId: true, status: true, price: true },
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
    // Open jobs: only those within the provider's travel radius, best
    // first (near, urgent, new); the page is cut after sorting.
    const openFeed = !(query.status && query.status !== 'PENDING');
    // Home and every work area the provider travels to.
    const bases = openFeed ? await new MatchingService(this.prisma).providerBases(providerId) : [];
    const boxes = bases.map((b) => boundingBox(b.lat, b.lng, b.radiusKm + 1));
    const rows = await this.prisma.job.findMany({
      where: {
        AND: [
          where,
          textFilter,
          boxes.length
            ? { OR: boxes.map((box) => ({ latitude: { gte: box.minLat, lte: box.maxLat }, longitude: { gte: box.minLng, lte: box.maxLng } })) }
            : {},
        ],
      },
      include: jobInclude,
      orderBy: { createdAt: 'desc' },
      ...(openFeed ? { take: FEED_WINDOW, skip: 0 } : page),
    });
    const withReach = rows.map((job) => ({ job, ...MatchingService.reach(bases, job) }));
    const jobs = openFeed
      ? withReach
          .filter((r) => r.inReach || bidByJob.has(r.job.id))
          .sort((a, b) => feedRank(b) - feedRank(a))
          .slice(page.skip, page.skip + page.take)
      : withReach;
    const counts = await this.liveBidCounts(jobs.map((j) => j.job.id));
    const active = await activeContactPairs(this.prisma, jobs.map((j) => ({ seekerId: j.job.seekerId, providerId })));
    return jobs.map(({ job, distanceKm, areaName }) => {
      const bid = bidByJob.get(job.id);
      const hired = bid ? isBidContactUnlocked(bid) : false;
      const unlocked = hired && active.has(`${job.seekerId}:${providerId}`);
      return toJobEntity(job, {
        showSeekerPhone: unlocked,
        exactPlace: hired,
        distanceKm,
        areaName: areaName ?? null,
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

  /** Offers still open that came in after the customer last looked. */
  private async newOfferCounts(jobs: { id: string; status: string; offersSeenAt: Date | null }[]): Promise<Map<string, number>> {
    const open = jobs.filter((j) => j.status === 'PENDING');
    const out = new Map<string, number>();
    if (open.length === 0) return out;
    const bids = await this.prisma.bid.findMany({
      where: { jobId: { in: open.map((j) => j.id) }, status: 'PENDING' },
      select: { jobId: true, createdAt: true },
    });
    const seen = new Map(open.map((j) => [j.id, j.offersSeenAt]));
    for (const b of bids) {
      const at = seen.get(b.jobId);
      if (!at || b.createdAt > at) out.set(b.jobId, (out.get(b.jobId) ?? 0) + 1);
    }
    return out;
  }

  /** The customer looked at the offers: the "new" dot goes away. */
  async markOffersSeen(id: string, actor: AuthUser): Promise<{ ok: true }> {
    const job = await this.prisma.job.findUnique({ where: { id }, select: { seekerId: true } });
    if (!job) throw new NotFoundException('Job not found.');
    if (job.seekerId !== actor.id) throw new ForbiddenException('Only the customer can do this.');
    await this.prisma.job.update({ where: { id }, data: { offersSeenAt: new Date() } });
    return { ok: true };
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
        const hired = bid ? isBidContactUnlocked(bid) : false;
        const active = hired ? await activeContactPairs(this.prisma, [{ seekerId: job.seekerId, providerId: actor.providerId }]) : new Set();
        const unlocked = hired && active.size > 0;
        return toJobEntity(job, {
          showSeekerPhone: unlocked,
          exactPlace: hired,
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
    await this.guard.check([dto.title, dto.description, dto.originalText], { userId: existing.seekerId, context: 'job' });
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
      await this.wallets.releaseBidFee(tx, bid, note, createdById);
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
  // the job is AWARDED, the bid ACCEPTED and its held coins taken, the
  // other pending bids REJECTED with their holds given back, both phones
  // unlock for the pair, and the offer's chat carries on.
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
      await this.wallets.captureBidHold(tx, bid);
      await tx.bid.update({ where: { id: bid.id }, data: { status: 'ACCEPTED' } });
      const others = await tx.bid.findMany({ where: { jobId: id, status: 'PENDING', id: { not: bid.id } } });
      for (const other of others) {
        await this.wallets.releaseBidFee(tx, other, 'The customer hired someone else');
      }
      await tx.bid.updateMany({
        where: { jobId: id, status: 'PENDING', id: { not: bid.id } },
        data: { status: 'REJECTED' },
      });
      // The chat about this offer carries on (now with numbers); one is
      // opened if they never chatted before hiring.
      const conversation = await tx.conversation.findUnique({ where: { bidId: bid.id } });
      if (!conversation) {
        await tx.conversation.create({
          data: { bookingId: null, jobId: id, bidId: bid.id, seekerId: job.seekerId, providerId: bid.providerId },
        });
      }
      const updated = await tx.job.update({ where: { id }, data: { status: 'AWARDED' }, include: jobInclude });
      return { awarded: updated, providerUserId: bid.provider.userId };
    });
    const entity = toJobEntity(awarded);
    this.gateway?.emitJobAwarded(awarded.seekerId, providerUserId, entity);
    this.push?.notify(providerUserId, hiredAlert({ id: awarded.id, title: awarded.title }, awarded.seeker.name));
    return entity;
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
    // Only providers inside the search box are read (indexed lat/lng),
    // then the exact distance and the shared score decide.
    const box = boundingBox(query.lat, query.lng, query.radiusKm);
    const rows = await this.prisma.provider.findMany({
      where: {
        user: { status: 'ACTIVE' },
        lat: { gte: box.minLat, lte: box.maxLat },
        lng: { gte: box.minLng, lte: box.maxLng },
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
        createdAt: true,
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
          joinedAt: p.createdAt,
          visitCharges: p.visitCharges,
          priceMin: p.priceMin,
          priceMax: p.priceMax,
          serviceId: p.services[0]?.id ?? null,
          serviceTitle: p.services[0]?.title ?? null,
        };
      })
      .filter((p) => p.distanceKm !== null && p.distanceKm <= query.radiusKm)
      .sort((a, b) => providerScore(b) - providerScore(a));
    return ranked.slice(0, query.limit).map(({ joinedAt: _joinedAt, ...rest }) => rest);
  }
}
