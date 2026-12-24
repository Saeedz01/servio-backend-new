import {
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
  Optional,
} from '@nestjs/common';
import { MatchingService } from '../matching/matching.service.js';
import { offerMatches } from '../matching/offer-match.js';
import { PushService } from '../push/push.service.js';
import { newOffer as newOfferAlert } from '../push/push-messages.js';
import { isRealCoordinatePair } from '../../common/field-schemas.js';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../../prisma/prisma.service.js';
import { ServioGateway } from '../../realtime/servio.gateway.js';
import { maskContacts } from '../../common/contact-screening.js';
import { ContactGuardService } from '../contact-guard/contact-guard.service.js';
import { activeContactPairs } from './contact-window.js';
import type { AuthUser } from '../../common/auth/auth-user.js';
import { SettingsService } from '../settings/settings.service.js';
import { WalletsService } from '../wallets/wallets.service.js';
import type { CreateBidDto } from './dto/create-bid.dto.js';
import type { UpdateBidDto } from './dto/update-bid.dto.js';
import type { ListBidsQuery } from './dto/list-bids.dto.js';
import { toBidEntity, type BidEntity, type BidViewOptions } from './entities/bid.entity.js';

const bidInclude = {
  provider: {
    include: {
      // phone is only passed to the entity for the seeker, once unlocked.
      user: { select: { name: true, phone: true } },
      providerServices: {
        include: { category: { select: { id: true, name: true } } },
        orderBy: { isPrimary: 'desc' as const },
      },
    },
  },
} as const;

type BidRow = Prisma.BidGetPayload<{ include: typeof bidInclude }>;

// Making an offer HOLDS the job's leadFeeCoins (taken from the balance
// in the same transaction that creates the bid, under a row lock on the
// job so the bid cap holds even when many providers bid at once). The
// hold is taken for good only if the customer hires this offer
// (jobs.service award); otherwise it comes back (withdraw, another offer
// hired, job cancelled or expired). Offer notes may not carry contact
// details (contact-guard), and the provider's number is shown only after
// hire.
@Injectable()
export class BidsService {
  private readonly settings: SettingsService;
  private readonly wallets: WalletsService;
  private readonly guard: ContactGuardService;

  constructor(
    private readonly prisma: PrismaService,
    @Optional() private readonly gateway?: ServioGateway,
    @Optional() settings?: SettingsService,
    @Optional() wallets?: WalletsService,
    @Optional() guard?: ContactGuardService,
    @Optional() private readonly push?: PushService,
  ) {
    this.settings = settings ?? new SettingsService(prisma);
    this.wallets = wallets ?? new WalletsService(prisma, this.settings);
    this.guard = guard ?? new ContactGuardService(prisma);
  }

  async create(dto: CreateBidDto): Promise<BidEntity & { walletBalance: number }> {
    const provider = await this.prisma.provider.findUnique({
      where: { id: dto.providerId },
      include: { user: { select: { id: true, status: true } } },
    });
    if (!provider) throw new NotFoundException('Provider not found.');
    if (provider.user.status !== 'ACTIVE') throw new ForbiddenException('Your account is not active.');
    await this.guard.assertCanReach(provider.user.id);
    await this.guard.check(dto.note ?? '', { userId: provider.user.id, context: 'offer' });
    const offered = await this.offeredCategories(dto.providerId);
    const { maxBidsPerJob } = await this.settings.getSettings();

    const { bid, balance, seekerId, jobTitle } = await this.prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT "id" FROM "jobs" WHERE "id" = ${dto.jobId}::uuid FOR UPDATE`;
      const job = await tx.job.findUnique({ where: { id: dto.jobId } });
      if (!job) throw new NotFoundException('Job not found.');
      if (job.status !== 'PENDING' || (job.expiresAt && job.expiresAt <= new Date())) {
        throw new ConflictException({ message: 'This job is no longer taking offers.', code: 'JOB_CLOSED' });
      }
      if (job.seekerId === provider.user.id) throw new ForbiddenException('You cannot bid on your own job.');
      if (!offered.includes(job.categoryId)) {
        throw new ForbiddenException({ message: 'This job is not in a category you offer.', code: 'CATEGORY_NOT_OFFERED' });
      }
      const base = isRealCoordinatePair(provider.lat, provider.lng)
        ? { lat: provider.lat, lng: provider.lng, radiusKm: provider.travelRadiusKm }
        : null;
      if (!MatchingService.reach(base, job).inReach) {
        throw new ForbiddenException({ message: 'This job is farther than you travel for work.', code: 'OUT_OF_AREA' });
      }
      const existing = await tx.bid.findUnique({
        where: { providerId_jobId: { providerId: dto.providerId, jobId: dto.jobId } },
      });
      if (existing) throw new ConflictException({ message: 'You already made an offer on this job.', code: 'ALREADY_BID' });
      const live = await tx.bid.count({ where: { jobId: dto.jobId, status: { in: ['PENDING', 'ACCEPTED'] } } });
      if (live >= maxBidsPerJob) {
        throw new ConflictException({ message: 'This job already has enough offers.', code: 'BID_CAP_REACHED' });
      }
      const created = await tx.bid.create({
        data: {
          providerId: dto.providerId,
          jobId: dto.jobId,
          price: dto.price,
          note: maskContacts(dto.note ?? ''),
          visitFee: dto.visitFee ?? 0,
          feeCoins: job.leadFeeCoins,
        },
        include: bidInclude,
      });
      const balanceAfter =
        job.leadFeeCoins > 0
          ? await this.wallets.charge(tx, dto.providerId, job.leadFeeCoins, 'BID_HOLD', {
              bidId: created.id,
              jobId: job.id,
              note: 'Held for your offer: taken only if you are hired',
            })
          : (await tx.providerTokenWallet.findUnique({ where: { providerId: dto.providerId } }))?.balance ?? 0;
      return { bid: created, balance: balanceAfter, seekerId: job.seekerId, jobTitle: job.title };
    });
    const entity = await this.toEntity(bid);
    this.gateway?.emitBidPlaced(seekerId, entity);
    if (this.push) {
      const live = await this.prisma.bid.count({ where: { jobId: dto.jobId, status: { in: ['PENDING', 'ACCEPTED'] } } });
      this.push.notify(seekerId, newOfferAlert({ id: dto.jobId, title: jobTitle }, entity.provider.name, bid.price, live));
    }
    return { ...entity, walletBalance: balance };
  }

  private async offeredCategories(providerId: string): Promise<string[]> {
    const rows = await this.prisma.providerService.findMany({ where: { providerId }, select: { categoryId: true } });
    if (rows.length) return [...new Set(rows.map((r) => r.categoryId))];
    const services = await this.prisma.service.findMany({ where: { providerId }, select: { categoryId: true } });
    return [...new Set(services.map((s) => s.categoryId))];
  }

  async findAll(query: ListBidsQuery, actor: AuthUser): Promise<BidEntity[]> {
    const where: Prisma.BidWhereInput = {
      ...(query.jobId ? { jobId: query.jobId } : {}),
      ...(query.status ? { status: query.status } : {}),
    };
    if (actor.role === 'provider') {
      where.providerId = actor.providerId!;
    } else if (actor.role === 'seeker') {
      // A seeker sees the offers on their own jobs only.
      where.job = { seekerId: actor.id };
    } else if (query.providerId) {
      where.providerId = query.providerId;
    }
    const bids = await this.prisma.bid.findMany({
      where,
      include: {
        ...bidInclude,
        job: { select: { seekerId: true, offersSeenAt: true, latitude: true, longitude: true, categoryId: true } },
        conversation: { select: { id: true } },
      },
      orderBy: { createdAt: 'desc' },
      take: query.limit,
      skip: query.offset,
    });
    const active = await activeContactPairs(
      this.prisma,
      bids.filter((b) => b.status === 'ACCEPTED').map((b) => ({ seekerId: b.job.seekerId, providerId: b.providerId })),
    );
    const isSeeker = actor.role === 'seeker';
    const matches = isSeeker ? await offerMatches(this.prisma, bids) : new Map();
    return this.toEntities(bids, (bid) => ({
      match: matches.get(bid.id),
      showProviderPhone: isSeeker,
      contactActive: active.has(`${bid.job.seekerId}:${bid.providerId}`),
      conversationId: bid.conversation?.id ?? null,
      ...(isSeeker ? { isNew: !bid.job.offersSeenAt || bid.createdAt > bid.job.offersSeenAt } : {}),
    }));
  }

  async findOne(id: string, actor: AuthUser): Promise<BidEntity> {
    const bid = await this.prisma.bid.findUnique({
      where: { id },
      include: { ...bidInclude, job: { select: { seekerId: true } }, conversation: { select: { id: true } } },
    });
    if (!bid) throw new NotFoundException('Offer not found.');
    const isSeeker = bid.job.seekerId === actor.id;
    if (actor.role !== 'admin' && !isSeeker && bid.providerId !== actor.providerId) {
      throw new NotFoundException('Offer not found.');
    }
    const active = await activeContactPairs(this.prisma, [{ seekerId: bid.job.seekerId, providerId: bid.providerId }]);
    return this.toEntity(bid, {
      showProviderPhone: isSeeker,
      contactActive: active.size > 0,
      conversationId: bid.conversation?.id ?? null,
    });
  }

  private async loadOwn(id: string, providerId: string) {
    const bid = await this.prisma.bid.findUnique({ where: { id } });
    if (!bid || bid.providerId !== providerId) throw new NotFoundException('Offer not found.');
    if (bid.status !== 'PENDING') throw new ConflictException('Only a pending offer can be changed.');
    return bid;
  }

  async update(id: string, dto: UpdateBidDto): Promise<BidEntity> {
    await this.loadOwn(id, dto.providerId);
    if (dto.note !== undefined) {
      const owner = await this.prisma.provider.findUniqueOrThrow({ where: { id: dto.providerId }, select: { userId: true } });
      await this.guard.assertCanReach(owner.userId);
      await this.guard.check(dto.note, { userId: owner.userId, context: 'offer' });
    }
    const bid = await this.prisma.bid.update({
      where: { id },
      data: {
        ...(dto.price !== undefined ? { price: dto.price } : {}),
        ...(dto.visitFee !== undefined ? { visitFee: dto.visitFee } : {}),
        ...(dto.note !== undefined ? { note: maskContacts(dto.note) } : {}),
      },
      include: { ...bidInclude, job: { select: { seekerId: true } } },
    });
    const entity = await this.toEntity(bid);
    this.gateway?.emitBidUpdated(bid.job.seekerId, { ...entity, bidId: entity.id });
    return entity;
  }

  /** Provider takes back an offer. The held coins come back. */
  async withdraw(id: string, providerId: string): Promise<BidEntity> {
    await this.loadOwn(id, providerId);
    await this.prisma.$transaction(async (tx) => {
      const changed = await tx.bid.updateMany({ where: { id, status: 'PENDING' }, data: { status: 'WITHDRAWN' } });
      if (changed.count !== 1) throw new ConflictException('Only a pending offer can be withdrawn.');
      const bid = await tx.bid.findUniqueOrThrow({ where: { id } });
      await this.wallets.releaseBidFee(tx, bid, 'You took back your offer');
    });
    const bid = await this.prisma.bid.findUniqueOrThrow({
      where: { id },
      include: { ...bidInclude, job: { select: { seekerId: true } } },
    });
    const entity = await this.toEntity(bid);
    this.gateway?.emitBidUpdated(bid.job.seekerId, { ...entity, bidId: entity.id });
    return entity;
  }

  private async toEntity(bid: BidRow, options: BidViewOptions = {}): Promise<BidEntity> {
    const [entity] = await this.toEntities([bid], () => options);
    return entity;
  }

  private async toEntities<T extends BidRow>(bids: T[], optionsFor: (bid: T) => BidViewOptions = () => ({})): Promise<BidEntity[]> {
    const subcategoryIds = [
      ...new Set(bids.flatMap((bid) => bid.provider.providerServices.flatMap((row) => row.subcategoryIds))),
    ];
    const namesById = new Map<string, string>();
    if (subcategoryIds.length > 0) {
      const rows = await this.prisma.serviceSubcategory.findMany({
        where: { id: { in: subcategoryIds } },
        select: { id: true, name: true },
      });
      for (const row of rows) namesById.set(row.id, row.name);
    }
    return bids.map((bid) => {
      const entity = toBidEntity(bid, namesById, optionsFor(bid));
      return { ...entity, provider: { ...entity.provider, about: maskContacts(entity.provider.about) } };
    });
  }
}
