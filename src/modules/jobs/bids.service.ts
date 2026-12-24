import {
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
  Optional,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../../prisma/prisma.service.js';
import { ServioGateway } from '../../realtime/servio.gateway.js';
import { maskContacts } from '../../common/contact-screening.js';
import type { AuthUser } from '../../common/auth/auth-user.js';
import { SettingsService } from '../settings/settings.service.js';
import { WalletsService } from '../wallets/wallets.service.js';
import type { CreateBidDto } from './dto/create-bid.dto.js';
import type { UpdateBidDto } from './dto/update-bid.dto.js';
import type { ListBidsQuery } from './dto/list-bids.dto.js';
import { toBidEntity, type BidEntity } from './entities/bid.entity.js';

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

// Bidding costs the job's leadFeeCoins, charged in the same
// transaction that creates the bid, under a row lock on the job so the
// bid cap holds even when many providers bid at once.
@Injectable()
export class BidsService {
  private readonly settings: SettingsService;
  private readonly wallets: WalletsService;

  constructor(
    private readonly prisma: PrismaService,
    @Optional() private readonly gateway?: ServioGateway,
    @Optional() settings?: SettingsService,
    @Optional() wallets?: WalletsService,
  ) {
    this.settings = settings ?? new SettingsService(prisma);
    this.wallets = wallets ?? new WalletsService(prisma, this.settings);
  }

  async create(dto: CreateBidDto): Promise<BidEntity & { walletBalance: number }> {
    const provider = await this.prisma.provider.findUnique({
      where: { id: dto.providerId },
      include: { user: { select: { id: true, status: true } } },
    });
    if (!provider) throw new NotFoundException('Provider not found.');
    if (provider.user.status !== 'ACTIVE') throw new ForbiddenException('Your account is not active.');
    const offered = await this.offeredCategories(dto.providerId);
    const { maxBidsPerJob } = await this.settings.getSettings();

    const { bid, balance, seekerId } = await this.prisma.$transaction(async (tx) => {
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
          ? await this.wallets.charge(tx, dto.providerId, job.leadFeeCoins, 'BID_FEE', {
              bidId: created.id,
              jobId: job.id,
              note: 'Offer on a job',
            })
          : (await tx.providerTokenWallet.findUnique({ where: { providerId: dto.providerId } }))?.balance ?? 0;
      return { bid: created, balance: balanceAfter, seekerId: job.seekerId };
    });
    const entity = await this.toEntity(bid);
    this.gateway?.emitBidPlaced(seekerId, entity);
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
      include: bidInclude,
      orderBy: { createdAt: 'desc' },
      take: query.limit,
      skip: query.offset,
    });
    return this.toEntities(bids, { showProviderPhone: actor.role === 'seeker' });
  }

  async findOne(id: string, actor: AuthUser): Promise<BidEntity> {
    const bid = await this.prisma.bid.findUnique({
      where: { id },
      include: { ...bidInclude, job: { select: { seekerId: true } } },
    });
    if (!bid) throw new NotFoundException('Offer not found.');
    const isSeeker = bid.job.seekerId === actor.id;
    if (actor.role !== 'admin' && !isSeeker && bid.providerId !== actor.providerId) {
      throw new NotFoundException('Offer not found.');
    }
    return this.toEntity(bid, { showProviderPhone: isSeeker });
  }

  private async loadOwn(id: string, providerId: string) {
    const bid = await this.prisma.bid.findUnique({ where: { id } });
    if (!bid || bid.providerId !== providerId) throw new NotFoundException('Offer not found.');
    if (bid.status !== 'PENDING') throw new ConflictException('Only a pending offer can be changed.');
    return bid;
  }

  async update(id: string, dto: UpdateBidDto): Promise<BidEntity> {
    await this.loadOwn(id, dto.providerId);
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

  /** Provider takes back an offer. The fee is not refunded (they chose to). */
  async withdraw(id: string, providerId: string): Promise<BidEntity> {
    await this.loadOwn(id, providerId);
    const changed = await this.prisma.bid.updateMany({ where: { id, status: 'PENDING' }, data: { status: 'WITHDRAWN' } });
    if (changed.count !== 1) throw new ConflictException('Only a pending offer can be withdrawn.');
    const bid = await this.prisma.bid.findUniqueOrThrow({
      where: { id },
      include: { ...bidInclude, job: { select: { seekerId: true } } },
    });
    const entity = await this.toEntity(bid);
    this.gateway?.emitBidUpdated(bid.job.seekerId, { ...entity, bidId: entity.id });
    return entity;
  }

  private async toEntity(bid: BidRow, options: { showProviderPhone?: boolean } = {}): Promise<BidEntity> {
    const [entity] = await this.toEntities([bid], options);
    return entity;
  }

  private async toEntities(bids: BidRow[], options: { showProviderPhone?: boolean } = {}): Promise<BidEntity[]> {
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
      const entity = toBidEntity(bid, namesById, options);
      return { ...entity, provider: { ...entity.provider, about: maskContacts(entity.provider.about) } };
    });
  }
}
