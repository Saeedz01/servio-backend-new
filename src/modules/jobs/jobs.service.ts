import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
  Optional,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../../prisma/prisma.service.js';
import {
  REAL_COORDINATES_MESSAGE,
  isRealCoordinatePair,
  isValidOptionalCoordinatePair,
} from '../../common/field-schemas.js';
import { ServioGateway } from '../../realtime/servio.gateway.js';
import { SettingsService } from '../settings/settings.service.js';
import { CONTACT_UNLOCK_TOKEN_COST } from '../../common/contact-unlock-cost.js';
import { SuspensionService } from '../users/suspension.service.js';
import type { CreateJobDto } from './dto/create-job.dto.js';
import type { UpdateJobDto } from './dto/update-job.dto.js';
import type { ListJobsQuery } from './dto/list-jobs.dto.js';
import type { AwardJobDto } from './dto/award-job.dto.js';
import type { RevealJobDto } from './dto/reveal-job.dto.js';
import { toJobEntity, type JobEntity } from './entities/job.entity.js';
import {
  isRevealActive,
  toContactRevealEntity,
  type ContactRevealEntity,
} from './entities/contact-reveal.entity.js';

// Revealing a job seeker's phone (reveal()) and awarding a bid
// (award()) each charge the provider the shared fixed unlock
// price, CONTACT_UNLOCK_TOKEN_COST (exactly 1 coin), once per
// seeker–provider pair while visibility lasts, atomically inside
// the transaction — never with a read-then-update.

// Most providers whose number is revealed for one job (the demo
// store's revealCount cap, PRD §6.5). Counts only charged reveals
// first attributed to the job; a free repeat reveal for an
// already-charged pair consumes no slot.
const MAX_REVEALS_PER_JOB = 3;

// Always load the seeker and the category together with a job, so
// the response can show who posted it and what it is about.
const jobInclude = {
  seeker: { select: { id: true, name: true, phone: true } },
  category: { select: { id: true, slug: true, name: true } },
} as const;

@Injectable()
export class JobsService {
  private readonly suspension: SuspensionService;
  private readonly settings: SettingsService;

  constructor(
    private readonly prisma: PrismaService,
    @Optional() private readonly gateway?: ServioGateway,
    @Optional() suspension?: SuspensionService,
    @Optional() settings?: SettingsService,
  ) {
    // Optional so unit tests can construct the service with only
    // the Prisma mock; in the app the module always provides the
    // shared SuspensionService and SettingsService. The fallbacks
    // use the same Prisma client, so the strike logic and the
    // settings read are still the single shared ones.
    this.settings = settings ?? new SettingsService(prisma);
    this.suspension = suspension ?? new SuspensionService(prisma, this.settings);
  }

  // The gate every seeker-side job write runs, on the job's own
  // seekerId: an expired suspension is cleared first, then a
  // seeker still inside the suspension window is refused with
  // the suspension end time in the 403 body. Runs before any
  // write, using the seeker row loaded here (the job entity
  // carries only the seekerId, not the suspension fields).
  private async gateSeeker(seekerId: string): Promise<void> {
    const seeker = await this.prisma.user.findUnique({
      where: { id: seekerId },
      include: { role: true },
    });
    if (!seeker) {
      throw new NotFoundException(`User "${seekerId}" was not found.`);
    }
    const current = await this.suspension.applyExpiryReset(seeker);
    this.suspension.assertNotSuspended(current, seeker.role.role);
  }

  // Post a job. Only a user with the seeker role can post one, and
  // the category must exist. Every job starts out PENDING. A
  // seeker inside a strike suspension is refused (403, with the
  // suspension end time) after an expired suspension is cleared.
  async create(dto: CreateJobDto): Promise<JobEntity> {
    // Real location required (DTO enforces it too; direct
    // callers get the same clear 400, never a stored 0,0 row).
    if (!isRealCoordinatePair(dto.latitude, dto.longitude)) {
      throw new BadRequestException(REAL_COORDINATES_MESSAGE);
    }
    const seeker = await this.prisma.user.findUnique({
      where: { id: dto.seekerId },
      include: { role: true },
    });
    if (!seeker) {
      throw new NotFoundException(`User "${dto.seekerId}" was not found.`);
    }
    if (seeker.role.role !== 'seeker') {
      throw new ForbiddenException('Only seekers can post jobs.');
    }
    const currentSeeker = await this.suspension.applyExpiryReset(seeker);
    this.suspension.assertNotSuspended(currentSeeker, seeker.role.role);
    const category = await this.prisma.serviceCategory.findUnique({
      where: { id: dto.categoryId },
    });
    if (!category) {
      throw new NotFoundException(`Service category "${dto.categoryId}" was not found.`);
    }
    const job = await this.prisma.job.create({
      data: {
        seekerId: dto.seekerId,
        categoryId: dto.categoryId,
        title: dto.title,
        description: dto.description ?? '',
        address: dto.address ?? '',
        latitude: dto.latitude,
        longitude: dto.longitude,
        locationName: dto.locationName?.trim() ?? '',
        requestedAt: dto.requestedAt,
      },
      include: jobInclude,
    });
    const entity = toJobEntity(job);
    this.gateway?.emitJobPosted(entity);
    return entity;
  }

  async findAll(query: ListJobsQuery): Promise<JobEntity[]> {
    // The relevance filter: a provider only sees jobs in categories
    // from their provider_services profile (all registered categories,
    // not only the single bookable services row). A provider with no
    // profile rows falls back to services for legacy accounts. A
    // suspended provider sees none. Awarded jobs this provider won
    // skip category relevance — they are looked up via ACCEPTED bids.
    let categoryFilter: string | { in: string[] } | undefined = query.categoryId;
    let awardedJobIds: string[] | undefined;
    if (query.providerId) {
      const provider = await this.prisma.provider.findUnique({
        where: { id: query.providerId },
        include: { user: { select: { status: true } } },
      });
      if (!provider) {
        throw new NotFoundException(`Provider "${query.providerId}" was not found.`);
      }
      if (provider.user.status !== 'ACTIVE') {
        return [];
      }
      if (query.status === 'AWARDED') {
        const accepted = await this.prisma.bid.findMany({
          where: { providerId: query.providerId, status: 'ACCEPTED' },
          select: { jobId: true },
        });
        awardedJobIds = [...new Set(accepted.map((b) => b.jobId))];
        if (awardedJobIds.length === 0) {
          return [];
        }
      } else {
        const profileRows = await this.prisma.providerService.findMany({
          where: { providerId: query.providerId },
          select: { categoryId: true },
        });
        let offered = [...new Set(profileRows.map((row) => row.categoryId))];
        if (offered.length === 0) {
          const services = await this.prisma.service.findMany({
            where: { providerId: query.providerId },
            select: { categoryId: true },
          });
          offered = [...new Set(services.map((s) => s.categoryId))];
        }
        if (offered.length === 0) {
          return [];
        }
        if (query.categoryId && !offered.includes(query.categoryId)) {
          return [];
        }
        categoryFilter = { in: offered };
      }
    }
    // Free-text search: a case-insensitive substring of the title
    // or the description. A blank q is no filter at all. It composes
    // with the other filters — every filter present must match.
    const q = query.q?.trim();
    const jobs = await this.prisma.job.findMany({
      where: {
        ...(awardedJobIds ? { id: { in: awardedJobIds } } : {}),
        seekerId: query.seekerId,
        ...(awardedJobIds ? {} : { categoryId: categoryFilter }),
        status: query.status,
        ...(q
          ? {
              OR: [
                { title: { contains: q, mode: 'insensitive' } },
                { description: { contains: q, mode: 'insensitive' } },
              ],
            }
          : {}),
      },
      include: jobInclude,
      orderBy: { createdAt: 'desc' },
    });
    return jobs.map(toJobEntity);
  }

  async findOne(id: string): Promise<JobEntity> {
    const job = await this.prisma.job.findUnique({ where: { id }, include: jobInclude });
    if (!job) {
      throw new NotFoundException(`Job "${id}" was not found.`);
    }
    return toJobEntity(job);
  }

  // Edit a job while it is still pending. The status is changed
  // through the award/cancel/complete endpoints, not here. A
  // strike-suspended seeker may not edit: the gate runs on the
  // job's seekerId before any write, ahead of the PENDING check.
  async update(id: string, dto: UpdateJobDto): Promise<JobEntity> {
    if (!isValidOptionalCoordinatePair(dto.latitude, dto.longitude)) {
      throw new BadRequestException(REAL_COORDINATES_MESSAGE);
    }
    const existing = await this.findOne(id);
    await this.gateSeeker(existing.seekerId);
    if (existing.status !== 'PENDING') {
      throw new ConflictException('Only a pending job can be edited.');
    }
    if (dto.categoryId) {
      const category = await this.prisma.serviceCategory.findUnique({
        where: { id: dto.categoryId },
      });
      if (!category) {
        throw new NotFoundException(`Service category "${dto.categoryId}" was not found.`);
      }
    }
    const data: Prisma.JobUpdateInput = {
      ...dto,
      ...(dto.locationName !== undefined ? { locationName: dto.locationName.trim() } : {}),
    };
    const job = await this.prisma.job.update({ where: { id }, data, include: jobInclude });
    return toJobEntity(job);
  }

  // Delete a pending job, only by the seeker who posted it. The
  // caller's seekerId arrives as a query parameter (there is no
  // auth layer yet — see delete-job.dto.ts); a missing seekerId is
  // a 400, a mismatch is a 403, and the ownership check runs
  // before the PENDING check, so a non-owner learns nothing about
  // the job's state. The bids on the job are deleted automatically
  // by the database, the pre-delete snapshot is returned, and the
  // seeker is told live with `job.deleted` after the delete
  // succeeds.
  async remove(id: string, seekerId: string): Promise<JobEntity> {
    if (!seekerId) {
      throw new BadRequestException('seekerId is required to delete a job.');
    }
    const job = await this.findOne(id);
    if (job.seekerId !== seekerId) {
      throw new ForbiddenException('Only the seeker who posted a job can delete it.');
    }
    // Strike-suspension gate: after ownership (so a non-owner
    // learns nothing extra), before the delete.
    await this.gateSeeker(job.seekerId);
    if (job.status !== 'PENDING') {
      throw new ConflictException('Only a pending job can be deleted.');
    }
    // The bids on the job are deleted automatically by the database.
    await this.prisma.job.delete({ where: { id } });
    this.gateway?.emitJobDeleted(job.seekerId, job);
    return job;
  }

  // Award a job to one bid, in a single transaction: the job becomes
  // AWARDED, the picked bid becomes ACCEPTED, and every other pending
  // bid on the job becomes REJECTED. The same transaction ALSO
  // unlocks the contact and opens the chat, so a failed award leaves
  // nothing behind and a successful one needs no second call:
  //  - Contact unlock reuses the reveal mechanism and charges the
  //    same fixed price as every unlock: exactly 1 coin from the
  //    awarded provider, once per seeker–provider pair while
  //    visibility lasts. A pair with an ACTIVE reveal row (already
  //    paid, or a legacy free award row still in its window) is
  //    charged nothing again; a pair with no row, or only an
  //    expired one, is charged 1 coin in this transaction and the
  //    row is created/refreshed with tokensCharged 1. If the
  //    provider's wallet cannot cover the coin the whole award
  //    fails with a 400 and nothing changes. The row's jobId stays
  //    NULL, so it consumes no slot in the per-job reveal cap,
  //    which counts rows attributed to the job; the pair check is
  //    global, so the unlock still holds for this job. The pair
  //    unique constraint is the backstop.
  //  - Conversation: one row with jobId set and bookingId NULL (the
  //    schema allows a booking-less conversation; jobId is unique).
  //    An existing conversation for the job is linked, never
  //    duplicated. The award itself is the unlock, so messages in
  //    it are open at once (see MessagesService).
  // After the transaction commits, both parties are told live with
  // `job.awarded`. The guards run first, before any write or emit,
  // so a rejected award changes nothing.
  async award(id: string, dto: AwardJobDto): Promise<JobEntity> {
    const job = await this.findOne(id);
    if (job.status !== 'PENDING') {
      throw new ConflictException('Only a pending job can be awarded.');
    }
    const bid = await this.prisma.bid.findUnique({ where: { id: dto.bidId } });
    if (!bid || bid.jobId !== id) {
      throw new NotFoundException(`Bid "${dto.bidId}" was not found on this job.`);
    }
    const provider = await this.prisma.provider.findUnique({
      where: { id: bid.providerId },
      select: { userId: true },
    });
    if (!provider) {
      throw new NotFoundException(`Provider "${bid.providerId}" was not found.`);
    }
    // Strike-suspension gate on the job's seeker, before the
    // award transaction runs.
    await this.gateSeeker(job.seekerId);
    const awarded = await this.prisma.$transaction(async (tx) => {
      // Charge first, before any status write: a provider who
      // cannot cover the 1-coin unlock fails the award with
      // nothing changed (the transaction would roll back anyway).
      const pairWhere = {
        seekerId_providerId: { seekerId: job.seekerId, providerId: bid.providerId },
      };
      const existingReveal = await tx.contactReveal.findUnique({ where: pairWhere });
      if (!existingReveal || !isRevealActive(existingReveal)) {
        const spent = await tx.providerTokenWallet.updateMany({
          where: { providerId: bid.providerId, balance: { gte: CONTACT_UNLOCK_TOKEN_COST } },
          data: { balance: { decrement: CONTACT_UNLOCK_TOKEN_COST } },
        });
        if (spent.count < 1) {
          throw new BadRequestException(
            `Insufficient coins. Awarding a job unlocks the contact and costs ${CONTACT_UNLOCK_TOKEN_COST} token.`,
          );
        }
        // Phone visibility ends at the award time plus the
        // configured contactVisibilityDays. An expired pair row is
        // refreshed in place (unique pair constraint); a new pair
        // gets a fresh row. jobId stays NULL either way.
        const settings = await this.settings.getSettings(tx);
        const expiresAt = new Date(
          Date.now() + settings.contactVisibilityDays * 24 * 60 * 60 * 1000,
        );
        if (existingReveal) {
          await tx.contactReveal.update({
            where: pairWhere,
            data: { expiresAt, jobId: null, tokensCharged: CONTACT_UNLOCK_TOKEN_COST },
          });
        } else {
          await tx.contactReveal.create({
            data: {
              providerId: bid.providerId,
              seekerId: job.seekerId,
              jobId: null,
              tokensCharged: CONTACT_UNLOCK_TOKEN_COST,
              expiresAt,
            },
          });
        }
      }
      const updated = await tx.job.update({
        where: { id },
        data: { status: 'AWARDED' },
        include: jobInclude,
      });
      await tx.bid.update({ where: { id: dto.bidId }, data: { status: 'ACCEPTED' } });
      await tx.bid.updateMany({
        where: { jobId: id, status: 'PENDING', id: { not: dto.bidId } },
        data: { status: 'REJECTED' },
      });
      const existingConversation = await tx.conversation.findUnique({
        where: { jobId: id },
      });
      if (!existingConversation) {
        await tx.conversation.create({
          data: {
            bookingId: null,
            jobId: id,
            seekerId: job.seekerId,
            providerId: bid.providerId,
          },
        });
      }
      return updated;
    });
    const entity = toJobEntity(awarded);
    this.gateway?.emitJobAwarded(job.seekerId, provider.userId, entity);
    return entity;
  }

  async cancel(id: string): Promise<JobEntity> {
    const job = await this.findOne(id);
    await this.gateSeeker(job.seekerId);
    if (job.status !== 'PENDING') {
      throw new ConflictException('Only a pending job can be cancelled.');
    }
    const cancelled = await this.prisma.job.update({
      where: { id },
      data: { status: 'CANCELLED' },
      include: jobInclude,
    });
    return toJobEntity(cancelled);
  }

  async complete(id: string): Promise<JobEntity> {
    const job = await this.findOne(id);
    await this.gateSeeker(job.seekerId);
    if (job.status !== 'AWARDED') {
      throw new ConflictException('Only an awarded job can be completed.');
    }
    const completed = await this.prisma.job.update({
      where: { id },
      data: { status: 'COMPLETED' },
      include: jobInclude,
    });
    return toJobEntity(completed);
  }

  // Reveal a job seeker's phone number to a provider for 1 token.
  // Charging rules, reconciled with the existing code (see the
  // constants above and the ContactReveal schema comment):
  //  - Price is 1 token, like a booking accept — NOT the demo
  //    store / WalletsService.spend path. The
  //    pinned contract for this endpoint fixes 1 token.
  //  - No double charge while visibility lasts: the pair (seeker,
  //    provider) is charged once per visibility window, however
  //    many jobs are revealed. The pair check runs BEFORE the
  //    per-job cap, exactly as the demo store's
  //    doReveal/exchangeNumbers return 'already' before 'full':
  //    a repeat reveal is free even on a full job, and consumes
  //    no cap slot. The @@unique([seekerId, providerId]) on
  //    ContactReveal is the database backstop.
  //  - Expiry: phone visibility ends at the reveal time plus the
  //    configured contactVisibilityDays, read from settings
  //    INSIDE the transaction. A NULL expiresAt (a reveal from
  //    before expiry existed) is grandfathered: visible forever.
  //    An expired pair falls through to the charge path: the cap
  //    counts only ACTIVE reveals for the job, the wallet is
  //    charged 1 token under the normal rules, and the SAME pair
  //    row is UPDATED (new expiresAt, this jobId, tokensCharged
  //    1) — no second row is created, and the pair's payment
  //    history stays in the one row. Expiry alone never
  //    re-charges: only a re-reveal after expiry does, as a
  //    normal charged reveal.
  //  - Per-job cap is 3 charged reveals, as the demo store defines
  //    it (job.revealCount >= 3). It counts ContactReveal rows
  //    first attributed to this job whose visibility is still
  //    active; expired rows and free repeats consume no slot.
  //  - The spend is the bookings-accept pattern: a conditional
  //    updateMany (balance >= 1) inside the transaction. A wallet
  //    that cannot cover the token matches nothing, the
  //    transaction fails with a 400, and no reveal row is created
  //    — the number stays hidden and nothing is charged.
  //  - A suspended provider cannot reveal, as in the demo store.
  async reveal(id: string, dto: RevealJobDto): Promise<ContactRevealEntity> {
    const provider = await this.prisma.provider.findUnique({
      where: { id: dto.providerId },
      include: { user: { select: { status: true } } },
    });
    if (!provider) {
      throw new NotFoundException(`Provider "${dto.providerId}" was not found.`);
    }
    if (provider.user.status !== 'ACTIVE') {
      throw new ForbiddenException('This provider account is not active.');
    }
    const job = await this.prisma.job.findUnique({
      where: { id },
      include: { seeker: { select: { id: true, phone: true } } },
    });
    if (!job) {
      throw new NotFoundException(`Job "${id}" was not found.`);
    }
    const pairWhere = {
      seekerId_providerId: { seekerId: job.seekerId, providerId: dto.providerId },
    };
    const existing = await this.prisma.contactReveal.findUnique({ where: pairWhere });
    if (existing && isRevealActive(existing)) {
      return toContactRevealEntity(
        existing,
        job.seeker.phone,
        true,
        await this.walletBalance(dto.providerId),
      );
    }
    try {
      const outcome = await this.prisma.$transaction(async (tx) => {
        const now = new Date();
        // Re-check inside the transaction: a concurrent reveal
        // may have activated the pair since the outer read.
        const inTx = await tx.contactReveal.findUnique({ where: pairWhere });
        if (inTx && isRevealActive(inTx)) {
          return { row: inTx, alreadyRevealed: true };
        }
        const revealedCount = await tx.contactReveal.count({
          where: {
            jobId: id,
            OR: [{ expiresAt: null }, { expiresAt: { gt: now } }],
          },
        });
        if (revealedCount >= MAX_REVEALS_PER_JOB) {
          throw new ConflictException(
            `This job has already reached the maximum of ${MAX_REVEALS_PER_JOB} contact reveals.`,
          );
        }
        const settings = await this.settings.getSettings(tx);
        const expiresAt = new Date(
          now.getTime() + settings.contactVisibilityDays * 24 * 60 * 60 * 1000,
        );
        const spent = await tx.providerTokenWallet.updateMany({
          where: { providerId: dto.providerId, balance: { gte: CONTACT_UNLOCK_TOKEN_COST } },
          data: { balance: { decrement: CONTACT_UNLOCK_TOKEN_COST } },
        });
        if (spent.count < 1) {
          throw new BadRequestException(
            `Insufficient coins. Revealing a contact costs ${CONTACT_UNLOCK_TOKEN_COST} token.`,
          );
        }
        if (inTx) {
          // Expired pair: refresh the SAME row (unique pair
          // constraint), re-attributing it to this job.
          const row = await tx.contactReveal.update({
            where: pairWhere,
            data: { expiresAt, jobId: id, tokensCharged: CONTACT_UNLOCK_TOKEN_COST },
          });
          return { row, alreadyRevealed: false };
        }
        const row = await tx.contactReveal.create({
          data: {
            providerId: dto.providerId,
            seekerId: job.seekerId,
            jobId: id,
            tokensCharged: CONTACT_UNLOCK_TOKEN_COST,
            expiresAt,
          },
        });
        return { row, alreadyRevealed: false };
      });
      return toContactRevealEntity(
        outcome.row,
        job.seeker.phone,
        outcome.alreadyRevealed,
        await this.walletBalance(dto.providerId),
      );
    } catch (error) {
      // A concurrent reveal for the same pair won the race and hit
      // the unique pair constraint: the pair was charged once, so
      // return that row — free if its visibility is active, as a
      // charged reveal otherwise — instead of surfacing a 500.
      if (isUniqueConstraintError(error)) {
        const raced = await this.prisma.contactReveal.findUnique({ where: pairWhere });
        if (raced) {
          return toContactRevealEntity(
            raced,
            job.seeker.phone,
            isRevealActive(raced),
            await this.walletBalance(dto.providerId),
          );
        }
      }
      throw error;
    }
  }

  private async walletBalance(providerId: string): Promise<number | null> {
    const wallet = await this.prisma.providerTokenWallet.findUnique({
      where: { providerId },
    });
    return wallet?.balance ?? null;
  }
}

// True when the error is a Prisma unique-constraint violation
// (P2002), whether raised by the real client or surfaced as a
// plain { code } object.
function isUniqueConstraintError(error: unknown): boolean {
  if (error instanceof Prisma.PrismaClientKnownRequestError) {
    return error.code === 'P2002';
  }
  return (
    typeof error === 'object' &&
    error !== null &&
    'code' in error &&
    (error as { code?: unknown }).code === 'P2002'
  );
}
