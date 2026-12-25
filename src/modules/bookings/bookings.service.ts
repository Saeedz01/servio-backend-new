import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
  Optional,
} from '@nestjs/common';
import { PrismaService } from '../../prisma/prisma.service.js';
import {
  REAL_COORDINATES_MESSAGE,
  isRealCoordinatePair,
  isValidOptionalCoordinatePair,
} from '../../common/field-schemas.js';
import { ServioGateway } from '../../realtime/servio.gateway.js';
import { SettingsService } from '../settings/settings.service.js';
import { SuspensionService } from '../users/suspension.service.js';
import { WalletsService } from '../wallets/wallets.service.js';
import { leadFeeFor } from '../wallets/pricing.js';
import { maskContacts } from '../../common/contact-screening.js';
import type { AuthUser } from '../../common/auth/auth-user.js';
import type { CreateBookingDto } from './dto/create-booking.dto.js';
import type { GetBookingQuery, ListBookingsQuery } from './dto/list-bookings.dto.js';
import type { UpdateBookingDto } from './dto/update-booking.dto.js';
import type { BookingActionDto } from './dto/booking-action.dto.js';
import {
  toBookingEntity,
  type BookingEntity,
} from './entities/booking.entity.js';

const bookingInclude = {
  seeker: { select: { id: true, name: true, phone: true } },
  service: {
    select: {
      id: true,
      providerId: true,
      title: true,
      description: true,
      priceAmount: true,
      visitCharges: true,
      categoryId: true,
      lat: true,
      lng: true,
      locationName: true,
      provider: {
        select: {
          id: true,
          userId: true,
          lat: true,
          lng: true,
          locationName: true,
          user: { select: { id: true, name: true, phone: true } },
        },
      },
    },
  },
} as const;

@Injectable()
export class BookingsService {
  private readonly suspension: SuspensionService;
  private readonly settings: SettingsService;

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

  private readonly wallets: WalletsService;

  async create(dto: CreateBookingDto): Promise<BookingEntity> {
    // Real location required (DTO enforces it too; direct
    // callers get the same clear 400, never a stored 0,0 row).
    if (!isRealCoordinatePair(dto.lat, dto.lng)) {
      throw new BadRequestException(REAL_COORDINATES_MESSAGE);
    }
    const seeker = await this.prisma.user.findUnique({
      where: { id: dto.seekerId },
      include: { role: true },
    });
    if (!seeker) throw new NotFoundException(`User "${dto.seekerId}" was not found.`);
    if (seeker.role.role !== 'seeker') {
      throw new ForbiddenException('Only seekers can request a booking.');
    }
    // Strike suspension gate: an expired suspension is cleared
    // first, then a seeker still inside the suspension window is
    // refused with the suspension end time in the 403 body.
    // Reads and provider-side writes are never gated.
    const currentSeeker = await this.suspension.applyExpiryReset(seeker);
    this.suspension.assertNotSuspended(currentSeeker, seeker.role.role);
    const service = await this.prisma.service.findUnique({
      where: { id: dto.serviceId },
      include: { provider: { select: { user: { select: { status: true } } } } },
    });
    if (!service) throw new NotFoundException(`Service "${dto.serviceId}" was not found.`);
    // The request form only lists ACTIVE services, but that is UI
    // enforcement only: a DRAFT or INACTIVE service must not be
    // bookable by sending its UUID directly.
    if (service.status !== 'ACTIVE') {
      throw new BadRequestException(
        `Service "${dto.serviceId}" is ${service.status} and cannot be booked. Only ACTIVE services can be booked.`,
      );
    }
    // A provider who toggled themselves unavailable (manual
    // UserStatus.SUSPENDED) is hidden from the seeker service
    // list/detail; booking them directly by UUID must fail the
    // same way, or the toggle means nothing. Distinct message so
    // the client can tell it from an inactive service.
    if (service.provider?.user?.status && service.provider.user.status !== 'ACTIVE') {
      throw new BadRequestException(
        'This provider is not currently available and cannot be booked.',
      );
    }
    // A named category must be one of the provider's registered
    // assignments (primary or secondary): a booking cannot be
    // requested for a category the provider never registered,
    // and there is no second service row to book against. The
    // service row's own category always qualifies — it is the
    // bookable primary — including for legacy providers with no
    // provider_services rows at all, whose primary category the
    // client legitimately names. When no category is named, the
    // booking is against the service row's own category and no
    // check runs.
    if (dto.categoryId && dto.categoryId !== service.categoryId) {
      const assignments = await this.prisma.providerService.findMany({
        where: { providerId: service.providerId },
        select: { categoryId: true },
      });
      if (!assignments.some((row) => row.categoryId === dto.categoryId)) {
        throw new BadRequestException(
          `Category "${dto.categoryId}" is not one of the provider's registered categories.`,
        );
      }
    }

    // The fee the provider pays to accept, fixed now from the budget.
    const category = await this.prisma.serviceCategory.findUnique({
      where: { id: dto.categoryId ?? service.categoryId },
      select: { leadFeeCoins: true },
    });
    const { leadFeeTiers } = await this.settings.getSettings();
    const leadFeeCoins = leadFeeFor({
      budgetMax: dto.budgetMax,
      categoryFee: category?.leadFeeCoins,
      tiers: leadFeeTiers,
    });
    const row = await this.prisma.booking.create({
      data: {
        budgetMax: dto.budgetMax ?? null,
        leadFeeCoins,
        seekerId: dto.seekerId,
        serviceId: dto.serviceId,
        ...(dto.categoryId ? { categoryId: dto.categoryId } : {}),
        address: dto.address,
        lat: dto.lat,
        lng: dto.lng,
        locationName: dto.locationName?.trim() ?? '',
        note: maskContacts(dto.note ?? ''),
        neededAt: dto.neededAt,
        status: 'PENDING',
      },
      include: bookingInclude,
    });
    // The creating seeker is a party; the booking is locked, so
    // both phones are masked in the response and the socket emit.
    const entity = toBookingEntity(row, { seekerId: dto.seekerId });
    const providerUserId = row.service.provider?.userId;
    if (providerUserId) {
      this.gateway?.emitBookingRequested(row.seekerId, providerUserId, entity);
    }
    return entity;
  }

  async findAll(query: ListBookingsQuery): Promise<BookingEntity[]> {
    if (!query.seekerId && !query.providerId && !query.asAdmin) {
      throw new ForbiddenException('Missing caller identity.');
    }
    const rows = await this.prisma.booking.findMany({
      take: query.limit,
      skip: query.offset,
      where: {
        seekerId: query.seekerId,
        serviceId: query.serviceId,
        status: query.status,
        ...(query.providerId ? { service: { providerId: query.providerId } } : {}),
      },
      include: bookingInclude,
      orderBy: { createdAt: 'desc' },
    });
    // seekerId/providerId are both filters and caller identity:
    // unlocked phones unmask only on rows where the claimed id
    // is a party (see toBookingEntity). No identity = masked.
    return rows.map((row) =>
      toBookingEntity(row, { seekerId: query.seekerId, providerId: query.providerId }),
    );
  }

  async findOne(id: string, identity?: GetBookingQuery, actor?: AuthUser): Promise<BookingEntity> {
    const row = await this.prisma.booking.findUnique({ where: { id }, include: bookingInclude });
    if (!row) throw new NotFoundException(`Booking "${id}" was not found.`);
    if (actor && actor.role !== 'admin' && row.seekerId !== actor.id && row.service.providerId !== actor.providerId) {
      throw new NotFoundException(`Booking "${id}" was not found.`);
    }
    return toBookingEntity(row, identity);
  }

  // The seeker edits their own request while it is still pending.
  // Status never changes here: accept / decline / cancel / complete
  // have their own routes (a status field here once let a caller
  // accept a booking without paying).
  async update(id: string, dto: UpdateBookingDto, actor: AuthUser): Promise<BookingEntity> {
    if (!isValidOptionalCoordinatePair(dto.lat, dto.lng)) {
      throw new BadRequestException(REAL_COORDINATES_MESSAGE);
    }
    const existing = await this.prisma.booking.findUnique({ where: { id } });
    if (!existing || (existing.seekerId !== actor.id && actor.role !== 'admin')) {
      throw new NotFoundException(`Booking "${id}" was not found.`);
    }
    if (existing.status !== 'PENDING') throw new ConflictException('Only a pending request can be edited.');
    const row = await this.prisma.booking.update({
      where: { id },
      data: {
        address: dto.address,
        note: dto.note === undefined ? undefined : maskContacts(dto.note),
        lat: dto.lat,
        lng: dto.lng,
        locationName: dto.locationName?.trim(),
        neededAt: dto.neededAt,
      },
      include: bookingInclude,
    });
    return toBookingEntity(row, { seekerId: row.seekerId });
  }

  /** Seeker cancels a pending or accepted request. A paid accept fee is not refunded. */
  async cancel(id: string, actor: AuthUser): Promise<BookingEntity> {
    return this.transition(id, actor, ['PENDING', 'ACCEPTED'], 'CANCELLED');
  }

  /** Seeker marks the work done (enables a review). */
  async complete(id: string, actor: AuthUser): Promise<BookingEntity> {
    return this.transition(id, actor, ['ACCEPTED'], 'COMPLETED');
  }

  private async transition(
    id: string,
    actor: AuthUser,
    from: ('PENDING' | 'ACCEPTED')[],
    to: 'CANCELLED' | 'COMPLETED',
  ): Promise<BookingEntity> {
    const existing = await this.prisma.booking.findUnique({ where: { id } });
    if (!existing || (existing.seekerId !== actor.id && actor.role !== 'admin')) {
      throw new NotFoundException(`Booking "${id}" was not found.`);
    }
    const changed = await this.prisma.booking.updateMany({ where: { id, status: { in: from } }, data: { status: to } });
    if (changed.count !== 1) {
      throw new ConflictException(`This booking cannot be ${to === 'CANCELLED' ? 'cancelled' : 'completed'} now.`);
    }
    const row = await this.prisma.booking.findUniqueOrThrow({ where: { id }, include: bookingInclude });
    return toBookingEntity(row, { seekerId: row.seekerId });
  }

  // Accept a pending booking: spend 1 token, unlock the contacts, and
  // open the conversation — all in one transaction. If the wallet
  // cannot cover the token, the conditional decrement matches nothing,
  // the transaction fails, and the booking stays PENDING. The
  // settings are read INSIDE the transaction, and phone visibility
  // ends at the unlock time plus the configured
  // contactVisibilityDays; the stored contactUnlocked flag stays
  // true as the durable record for the messages gate and review
  // eligibility, and never expires.
  async accept(id: string, dto: BookingActionDto): Promise<BookingEntity> {
    const existing = await this.prisma.booking.findUnique({
      where: { id },
      include: bookingInclude,
    });
    if (!existing) throw new NotFoundException(`Booking "${id}" was not found.`);
    if (existing.service.providerId !== dto.providerId) {
      throw new ForbiddenException('Only the provider who owns the service can accept this booking.');
    }
    if (existing.status !== 'PENDING') {
      throw new ConflictException('Only a pending booking can be accepted.');
    }
    const fee =
      existing.leadFeeCoins > 0
        ? existing.leadFeeCoins
        : leadFeeFor({ tiers: (await this.settings.getSettings()).leadFeeTiers });
    const updated = await this.prisma.$transaction(async (tx) => {
      // Only one accept can win: the status flips under a condition.
      const claimed = await tx.booking.updateMany({ where: { id, status: 'PENDING' }, data: { status: 'ACCEPTED' } });
      if (claimed.count !== 1) throw new ConflictException('Only a pending booking can be accepted.');
      await this.wallets.charge(tx, dto.providerId, fee, 'LEAD_FEE', {
        bookingId: id,
        note: 'Accepted a direct request',
      });
      const settings = await this.settings.getSettings(tx);
      const contactExpiresAt = new Date(
        Date.now() + settings.contactVisibilityDays * 24 * 60 * 60 * 1000,
      );
      const accepted = await tx.booking.update({
        where: { id },
        data: { status: 'ACCEPTED', contactUnlocked: true, contactExpiresAt, leadFeeCoins: fee },
        include: bookingInclude,
      });
      await tx.conversation.create({
        data: { bookingId: id, seekerId: existing.seekerId, providerId: dto.providerId },
      });
      return accepted;
    });
    // The accepting provider is a party: unlocked phones show
    // in the response and in the emit to both parties' rooms.
    const entity = toBookingEntity(updated, { providerId: dto.providerId });
    const providerUserId = updated.service.provider?.userId;
    if (providerUserId) {
      this.gateway?.emitBookingAccepted(updated.seekerId, providerUserId, entity);
    }
    return entity;
  }

  // Decline a pending booking: no token movement, no conversation.
  async decline(id: string, dto: BookingActionDto): Promise<BookingEntity> {
    const existing = await this.prisma.booking.findUnique({
      where: { id },
      include: bookingInclude,
    });
    if (!existing) throw new NotFoundException(`Booking "${id}" was not found.`);
    if (existing.service.providerId !== dto.providerId) {
      throw new ForbiddenException('Only the provider who owns the service can decline this booking.');
    }
    if (existing.status !== 'PENDING') {
      throw new ConflictException('Only a pending booking can be declined.');
    }
    const row = await this.prisma.booking.update({
      where: { id },
      data: { status: 'DECLINED' },
      include: bookingInclude,
    });
    const entity = toBookingEntity(row, { providerId: dto.providerId });
    const providerUserId = row.service.provider?.userId;
    if (providerUserId) {
      this.gateway?.emitBookingDeclined(row.seekerId, providerUserId, entity);
    }
    return entity;
  }
}
