import { ConflictException, Injectable, NotFoundException, Optional } from '@nestjs/common';
import { PrismaService } from '../../prisma/prisma.service.js';
import { ServioGateway } from '../../realtime/servio.gateway.js';
import type { CreateBidDto } from './dto/create-bid.dto.js';
import type { UpdateBidDto } from './dto/update-bid.dto.js';
import type { ListBidsQuery } from './dto/list-bids.dto.js';
import { toBidEntity, type BidEntity } from './entities/bid.entity.js';

// Load listing + category profile with each bid so the seeker
// bid-details card can show real experience, rates, location and
// every registered category — not just the provider name/photo.
// No phone is loaded: bid responses never carry one.
const bidInclude = {
  provider: {
    include: {
      user: { select: { name: true } },
      providerServices: {
        include: { category: { select: { id: true, name: true } } },
        orderBy: { isPrimary: 'desc' as const },
      },
    },
  },
} as const;

@Injectable()
export class BidsService {
  constructor(
    private readonly prisma: PrismaService,
    @Optional() private readonly gateway?: ServioGateway,
  ) {}

  // Bid on a job. A provider can bid only once per job, and only
  // while the job is still pending.
  async create(dto: CreateBidDto): Promise<BidEntity> {
    const provider = await this.prisma.provider.findUnique({ where: { id: dto.providerId } });
    if (!provider) {
      throw new NotFoundException(`Provider "${dto.providerId}" was not found.`);
    }
    const job = await this.prisma.job.findUnique({ where: { id: dto.jobId } });
    if (!job) {
      throw new NotFoundException(`Job "${dto.jobId}" was not found.`);
    }
    if (job.status !== 'PENDING') {
      throw new ConflictException('Bids can only be made on a pending job.');
    }
    const existing = await this.prisma.bid.findUnique({
      where: { providerId_jobId: { providerId: dto.providerId, jobId: dto.jobId } },
    });
    if (existing) {
      throw new ConflictException('This provider has already bid on this job.');
    }
    const bid = await this.prisma.bid.create({
      data: {
        providerId: dto.providerId,
        jobId: dto.jobId,
        price: dto.price ?? 0,
        note: dto.note ?? '',
        visitFee: dto.visitFee ?? 0,
      },
      include: bidInclude,
    });
    const entity = await this.toEntity(bid);
    this.gateway?.emitBidPlaced(job.seekerId, entity);
    return entity;
  }

  async findAll(query: ListBidsQuery): Promise<BidEntity[]> {
    if (query.jobId) {
      const job = await this.prisma.job.findUnique({ where: { id: query.jobId } });
      if (!job) {
        throw new NotFoundException(`Job "${query.jobId}" was not found.`);
      }
    }
    const bids = await this.prisma.bid.findMany({
      where: {
        jobId: query.jobId,
        providerId: query.providerId,
        status: query.status,
      },
      include: bidInclude,
      orderBy: { createdAt: 'desc' },
    });
    return this.toEntities(bids);
  }

  async findOne(id: string): Promise<BidEntity> {
    const bid = await this.prisma.bid.findUnique({ where: { id }, include: bidInclude });
    if (!bid) {
      throw new NotFoundException(`Bid "${id}" was not found.`);
    }
    return this.toEntity(bid);
  }

  // Edit a bid while it is still pending. After the database write
  // succeeds, the seeker is told live, in the same room and with
  // the same bid shape as a new bid, so the seeker sees the edit
  // without refreshing. A failed edit throws before this point
  // and emits nothing. The payload carries `bidId` alongside the
  // bid's own `id`, so the client can match it by either name.
  async update(id: string, dto: UpdateBidDto): Promise<BidEntity> {
    const existing = await this.findOne(id);
    if (existing.status !== 'PENDING') {
      throw new ConflictException('Only a pending bid can be edited.');
    }
    const bid = await this.prisma.bid.update({
      where: { id },
      data: { ...dto },
      include: bidInclude,
    });
    const entity = await this.toEntity(bid);
    const job = await this.prisma.job.findUnique({ where: { id: entity.jobId } });
    if (job) {
      this.gateway?.emitBidUpdated(job.seekerId, { ...entity, bidId: entity.id });
    }
    return entity;
  }

  async withdraw(id: string): Promise<BidEntity> {
    const existing = await this.findOne(id);
    if (existing.status !== 'PENDING') {
      throw new ConflictException('Only a pending bid can be withdrawn.');
    }
    const bid = await this.prisma.bid.update({
      where: { id },
      data: { status: 'WITHDRAWN' },
      include: bidInclude,
    });
    return this.toEntity(bid);
  }

  async remove(id: string): Promise<BidEntity> {
    const bid = await this.findOne(id);
    if (bid.status !== 'PENDING') {
      throw new ConflictException('Only a pending bid can be deleted.');
    }
    await this.prisma.bid.delete({ where: { id } });
    return bid;
  }

  private async toEntity(
    bid: Parameters<typeof toBidEntity>[0],
  ): Promise<BidEntity> {
    const [entity] = await this.toEntities([bid]);
    return entity;
  }

  private async toEntities(
    bids: Parameters<typeof toBidEntity>[0][],
  ): Promise<BidEntity[]> {
    const subcategoryIds = [
      ...new Set(
        bids.flatMap((bid) =>
          bid.provider.providerServices.flatMap((row) => row.subcategoryIds),
        ),
      ),
    ];
    const namesById = new Map<string, string>();
    if (subcategoryIds.length > 0) {
      const rows = await this.prisma.serviceSubcategory.findMany({
        where: { id: { in: subcategoryIds } },
        select: { id: true, name: true },
      });
      for (const row of rows) namesById.set(row.id, row.name);
    }
    return bids.map((bid) => toBidEntity(bid, namesById));
  }
}
