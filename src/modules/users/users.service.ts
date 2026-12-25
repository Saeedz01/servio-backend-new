import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
  Optional,
  UnauthorizedException,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';
import * as bcrypt from 'bcryptjs';
import { PrismaService } from '../../prisma/prisma.service.js';
import {
  REAL_COORDINATES_MESSAGE,
  isRealCoordinatePair,
  isValidOptionalCoordinatePair,
} from '../../common/field-schemas.js';
import type { CreateUserDto } from './dto/create-user.dto.js';
import type { UpdateUserDto } from './dto/update-user.dto.js';
export interface LoginDto { phone: string; password: string }
import type { LiftSuspensionDto } from './dto/lift-suspension.dto.js';
import { toUserEntity, type UserEntity } from './entities/user.entity.js';
import {
  SUSPENSION_REMOVED_EARLY_REASON,
  toSuspensionHistoryEntity,
  type SuspensionHistoryEntity,
} from './entities/suspension-history.entity.js';
import { SuspensionService } from './suspension.service.js';
import { ProviderServicesService } from '../provider-services/provider-services.service.js';
import { WalletsService } from '../wallets/wallets.service.js';
import { maskContacts } from '../../common/contact-screening.js';
import { SettingsService } from '../settings/settings.service.js';

// Always load the role and the provider row together with a user, so
// the response can show the role name and the profile picture. The
// provider's wallet balance rides along so every user response
// (list included) carries the real coinBalance for the admin table.
// bcrypt hash of a random string: compared against when the phone is
// unknown so a failed login takes the same time either way.
const DUMMY_BCRYPT_HASH = '$2a$10$CwTycUXWue0Thq9StjUM0uJ8.qzKX1E2nI0B1jL1J2q6aZ0Yb3l7e';

const userInclude = {
  role: true,
  provider: {
    include: {
      tokenWallet: { select: { balance: true } },
      workAreas: { select: { id: true, name: true, lat: true, lng: true, radiusKm: true }, orderBy: { createdAt: 'asc' } },
    },
  },
} as const;

@Injectable()
export class UsersService {
  private readonly suspension: SuspensionService;
  private readonly providerServices: ProviderServicesService;
  private readonly wallets: WalletsService;

  constructor(
    private readonly prisma: PrismaService,
    @Optional() suspension?: SuspensionService,
    @Optional() providerServices?: ProviderServicesService,
    @Optional() wallets?: WalletsService,
  ) {
    this.wallets = wallets ?? new WalletsService(prisma, new SettingsService(prisma));
    // Optional so unit tests can construct the service with only
    // the Prisma mock; in the app the module always provides the
    // shared SuspensionService and ProviderServicesService. The
    // fallbacks use the same Prisma client, so the strike logic
    // and the profile logic are still the single shared ones.
    this.suspension = suspension ?? new SuspensionService(prisma);
    this.providerServices = providerServices ?? new ProviderServicesService(prisma);
  }

  // Register a new user. The phone number must be unique. When the role
  // is "provider", a provider row is created in the same step.
  // When a serviceProfile payload is present (providers only),
  // the user, provider row, wallet AND profile rows are created
  // in ONE transaction: any failure (unknown category or
  // subcategory, limit violation, duplicate assignment) rolls
  // everything back, so no partial or duplicate records remain.
  // Without a serviceProfile, registration is exactly the
  // single create it always was.
  async register(dto: CreateUserDto): Promise<UserEntity> {
    const existing = await this.prisma.user.findUnique({ where: { phone: dto.phone } });
    if (existing) {
      throw new ConflictException('A user with this phone number already exists.');
    }
    const role = await this.prisma.role.findUnique({ where: { role: dto.role } });
    if (!role) {
      throw new NotFoundException(`Role "${dto.role}" does not exist.`);
    }
    if (dto.serviceProfile && role.role !== 'provider') {
      throw new BadRequestException(
        'serviceProfile is only allowed when registering a provider.',
      );
    }
    if (dto.providerListing && role.role !== 'provider') {
      throw new BadRequestException(
        'providerListing is only allowed when registering a provider.',
      );
    }
    // A provider listing carries the signup location: it must be
    // a real coordinate pair (the DTO enforces this too; direct
    // callers get the same clear 400 here).
    if (
      dto.providerListing &&
      !isRealCoordinatePair(dto.providerListing.lat, dto.providerListing.lng)
    ) {
      throw new BadRequestException(REAL_COORDINATES_MESSAGE);
    }
    const password = await bcrypt.hash(dto.password, 10);
    const serviceProfile = dto.serviceProfile;
    const listing = dto.providerListing;
    if (!serviceProfile) {
      const user = await this.prisma.user.create({
        data: {
          name: maskContacts(dto.name),
          phone: dto.phone,
          password,
          roleId: role.id,
          provider:
            role.role === 'provider'
              ? {
                  create: {
                    profilePic: dto.profilePic,
                    ...(listing
                      ? {
                          about: maskContacts(listing.about?.trim() ?? ''),
                          photos: listing.photos ?? [],
                          address: listing.address?.trim() ?? '',
                          lat: listing.lat ?? 0,
                          lng: listing.lng ?? 0,
                          locationName: listing.locationName?.trim() ?? '',
                          visitCharges: listing.visitCharges ?? 0,
                          ...(listing.travelRadiusKm ? { travelRadiusKm: listing.travelRadiusKm } : {}),
                          priceMin: listing.priceMin ?? 0,
                          priceMax: listing.priceMax ?? 0,
                          availability: (listing.availability ?? {}) as object,
                        }
                      : {}),
                  },
                }
              : undefined,
        },
        include: userInclude,
      });
      if (!user.provider) return toUserEntity(user);
      // New providers get the welcome bonus, recorded in the ledger.
      await this.wallets.createForProvider(user.provider.id);
      const withWallet = await this.prisma.user.findUniqueOrThrow({ where: { id: user.id }, include: userInclude });
      return toUserEntity(withWallet);
    }
    if (!listing) {
      throw new BadRequestException(
        'providerListing is required when serviceProfile is provided.',
      );
    }
    // Validate categories/limits before the write TX so Neon
    // interactive transactions on Vercel stay short (avoids P2028).
    await this.providerServices.validateAssignments(serviceProfile.assignments);
    const photos = listing.photos ?? [];
    const profilePic = dto.profilePic;
    // Keep the interactive TX lean: large data-URL photos are
    // written after commit. Embedding them inside the TX was
    // closing the Neon transaction mid-flight (P2028).
    const created = await this.prisma.$transaction(
      async (tx) => {
        const user = await tx.user.create({
          data: {
            name: maskContacts(dto.name),
            phone: dto.phone,
            password,
            roleId: role.id,
            provider: {
              create: {
                about: maskContacts(listing.about?.trim() ?? ''),
                photos: [],
                address: listing.address?.trim() ?? '',
                lat: listing.lat ?? 0,
                lng: listing.lng ?? 0,
                locationName: listing.locationName?.trim() ?? '',
                visitCharges: listing.visitCharges ?? 0,
                ...(listing.travelRadiusKm ? { travelRadiusKm: listing.travelRadiusKm } : {}),
                priceMin: listing.priceMin ?? 0,
                priceMax: listing.priceMax ?? 0,
                availability: (listing.availability ?? {}) as object,
              },
            },
          },
          include: userInclude,
        });
        if (!user.provider) {
          throw new Error('Provider row was not created during registration.');
        }
        await this.providerServices.createProfileRows(
          tx,
          user.provider.id,
          serviceProfile.assignments,
          { alreadyValidated: true },
        );
        await this.wallets.createForProvider(user.provider.id, tx);
        const full = await tx.user.findUnique({ where: { id: user.id }, include: userInclude });
        if (!full) {
          throw new NotFoundException(`User "${user.id}" was not found.`);
        }
        return full;
      },
      { maxWait: 15_000, timeout: 60_000 },
    );
    if (created.provider && (photos.length > 0 || profilePic)) {
      await this.prisma.provider.update({
        where: { id: created.provider.id },
        data: {
          ...(profilePic ? { profilePic } : {}),
          ...(photos.length > 0 ? { photos } : {}),
        },
      });
      created.provider.profilePic = profilePic ?? created.provider.profilePic;
      created.provider.photos = photos.length > 0 ? photos : created.provider.photos;
    }
    return toUserEntity(created);
  }

  // Phone + password login. Wrong phone or wrong password both give the
  // same 401, so nobody can tell which part was wrong. After the
  // credentials check, an expired suspension is cleared (so the
  // response reports the fresh state) — and a seeker still inside
  // a STRIKE suspension is DENIED with a 403 carrying the reason,
  // the suspension end, the current configured duration and the
  // strike count. A manual UserStatus.SUSPENDED never denies
  // login: the provider availability toggle uses that status, and
  // denying login would trap providers. Providers and admins are
  // never strike-suspended (see SuspensionService).
  async login(dto: LoginDto): Promise<UserEntity> {
    const user = await this.prisma.user.findUnique({
      where: { phone: dto.phone },
      include: userInclude,
    });
    // Compare against a dummy hash for unknown phones too, so the
    // response time does not reveal which numbers are registered.
    const passwordOk = await bcrypt.compare(dto.password, user?.password ?? DUMMY_BCRYPT_HASH);
    if (!user || !passwordOk) {
      throw new UnauthorizedException('Invalid phone number or password.');
    }
    return this.signInEntity(user.id);
  }

  /**
   * The checks every sign-in runs (password or OTP): clears an
   * expired strike suspension, refuses an active one with the
   * structured ACCOUNT_SUSPENDED body, and returns the user entity.
   */
  async signInEntity(userId: string): Promise<UserEntity> {
    const user = await this.prisma.user.findUnique({ where: { id: userId }, include: userInclude });
    if (!user) {
      throw new UnauthorizedException('Invalid phone number or password.');
    }
    const current = await this.suspension.applyExpiryReset(user);
    const denial = await this.suspension.suspensionDenial(current, user.role.role);
    if (denial) {
      throw new ForbiddenException({
        message: 'This account is suspended because of approved reports.',
        code: 'ACCOUNT_SUSPENDED',
        reason: denial.reason,
        suspendedUntil: denial.suspendedUntil.toISOString(),
        suspensionDurationDays: denial.durationDays,
        approvedStrikes: denial.approvedStrikes,
      });
    }
    const approvedStrikes = await this.suspension.countStrikes(user.id);
    return toUserEntity({ ...user, suspendedUntil: current.suspendedUntil }, approvedStrikes);
  }

  /** Sets a new password (after an OTP reset). */
  async setPassword(userId: string, password: string): Promise<void> {
    await this.prisma.user.update({
      where: { id: userId },
      data: { password: await bcrypt.hash(password, 10) },
    });
  }

  async findAll(): Promise<UserEntity[]> {
    const users = await this.prisma.user.findMany({
      include: userInclude,
      orderBy: { createdAt: 'desc' },
    });
    // One strike count per user (N+1, accepted: see user.entity.ts).
    return Promise.all(
      users.map(async (user) =>
        toUserEntity(user, await this.suspension.countStrikes(user.id), { maskPhone: true }),
      ),
    );
  }

  // GET /users/:id: phone ALWAYS masked, like the list. Internal
  // callers that need the self response (update/remove/lift
  // returns, the status-change actor check) use findOneSelf.
  async findOne(id: string): Promise<UserEntity> {
    return this.findOneInternal(id, true);
  }

  private async findOneSelf(id: string): Promise<UserEntity> {
    return this.findOneInternal(id, false);
  }

  private async findOneInternal(id: string, maskPhone: boolean): Promise<UserEntity> {
    const user = await this.prisma.user.findUnique({ where: { id }, include: userInclude });
    if (!user) {
      throw new NotFoundException(`User "${id}" was not found.`);
    }
    // GET /users/:id stays UNGATED: it always returns the user,
    // suspended or not — the frontend suspension screen depends
    // on reading isSuspended / suspendedUntil from this response.
    const approvedStrikes = await this.suspension.countStrikes(id);
    return toUserEntity(user, approvedStrikes, { maskPhone });
  }

  async update(id: string, dto: UpdateUserDto): Promise<UserEntity> {
    await this.findOneSelf(id);
    // A profile-location patch must carry a complete real pair
    // (DTO enforces it too; same clear 400 for direct callers).
    if (
      dto.providerListing &&
      !isValidOptionalCoordinatePair(dto.providerListing.lat, dto.providerListing.lng)
    ) {
      throw new BadRequestException(REAL_COORDINATES_MESSAGE);
    }
    const { profilePic, password, actorId, providerListing, ...rest } = dto;
    // Status-change guard. The target check above runs first, so an
    // unknown target is a 404 as before; this guard then runs before
    // any write, and a rejected change writes nothing. A request
    // that does not change `status` is unaffected: no actorId is
    // needed for ordinary profile edits.
    //
    // CAVEAT — id-based identity, NOT authentication: there is no
    // auth layer (no JWT, no guard) anywhere in this backend, so
    // `actorId` is whatever the caller claims. Anyone who knows an
    // admin's id (or the target's own id) can pass this check. Real
    // ownership needs an auth layer that derives the caller from a
    // verified token instead of trusting a body field; until then
    // this guard only stops casual / accidental status changes,
    // such as the frontend sending a status toggle without an
    // actor. `actorId` is never written to the database.
    if (rest.status !== undefined) {
      if (!actorId) {
        throw new ForbiddenException('actorId is required to change a user status.');
      }
      const actor = await this.findOneSelf(actorId);
      if (actorId !== id && actor.role !== 'admin') {
        throw new ForbiddenException('Only the user themselves or an admin can change a status.');
      }
    }
    if (dto.phone) {
      const clash = await this.prisma.user.findUnique({ where: { phone: dto.phone } });
      if (clash && clash.id !== id) {
        throw new ConflictException('A user with this phone number already exists.');
      }
    }
    const data: Prisma.UserUpdateInput = { ...rest, ...(rest.name !== undefined ? { name: maskContacts(rest.name) } : {}) };
    if (password) {
      data.password = await bcrypt.hash(password, 10);
    }
    await this.prisma.user.update({ where: { id }, data });
    // Profile picture + listing fields go on the provider row.
    if (profilePic !== undefined || providerListing) {
      const provider = await this.prisma.provider.findUnique({ where: { userId: id } });
      if (provider) {
        await this.prisma.$transaction(async (tx) => {
          await tx.provider.update({
            where: { id: provider.id },
            data: {
              ...(profilePic !== undefined ? { profilePic } : {}),
              ...(providerListing?.about !== undefined
                ? { about: maskContacts(providerListing.about.trim()) }
                : {}),
              ...(providerListing?.photos !== undefined ? { photos: providerListing.photos } : {}),
              ...(providerListing?.address !== undefined
                ? { address: providerListing.address.trim() }
                : {}),
              ...(providerListing?.lat !== undefined ? { lat: providerListing.lat } : {}),
              ...(providerListing?.lng !== undefined ? { lng: providerListing.lng } : {}),
              ...(providerListing?.locationName !== undefined
                ? { locationName: providerListing.locationName.trim() }
                : {}),
              ...(providerListing?.visitCharges !== undefined
                ? { visitCharges: providerListing.visitCharges }
                : {}),
              ...(providerListing?.travelRadiusKm !== undefined
                ? { travelRadiusKm: providerListing.travelRadiusKm }
                : {}),
              ...(providerListing?.priceMin !== undefined
                ? { priceMin: providerListing.priceMin }
                : {}),
              ...(providerListing?.priceMax !== undefined
                ? { priceMax: providerListing.priceMax }
                : {}),
              ...(providerListing?.availability !== undefined
                ? { availability: providerListing.availability as object }
                : {}),
            },
          });
          if (providerListing) {
            await this.providerServices.syncBookableFromProvider(tx, provider.id);
          }
        });
      }
    }
    return this.findOneSelf(id);
  }

  // Lift a strike suspension early, by an admin. Order of checks:
  // unknown user 404, non-admin 403, not currently strike-
  // suspended 409. The lift itself is ONE transaction with a
  // conditional update (suspendedUntil still in the future), so
  // a suspension that expired between the check and the write
  // also ends in a 409 instead of a spurious lift. The lift
  // clears suspendedUntil only: lastStrikeResetAt is UNTOUCHED,
  // so the strike count is preserved and the same strikes can
  // suspend again; the user status is NOT changed. A
  // REMOVED_EARLY history row is recorded in the same
  // transaction, carrying the old suspendedUntil, the current
  // strike count, the duration snapshot from the latest APPLIED
  // row (or null when there is none), and the lifting admin.
  // Manual-SUSPENDED users (no suspendedUntil) get a 409 here:
  // their status is changed only through PATCH /users/:id.
  async liftSuspension(id: string, dto: LiftSuspensionDto): Promise<UserEntity> {
    const user = await this.prisma.user.findUnique({
      where: { id },
      include: { role: true },
    });
    if (!user) {
      throw new NotFoundException(`User "${id}" was not found.`);
    }
    await this.requireAdmin(dto.adminId);
    if (!this.suspension.isSuspended(user, user.role.role)) {
      throw new ConflictException(
        'Only a user currently suspended because of approved reports can have the suspension lifted.',
      );
    }
    const now = new Date();
    await this.prisma.$transaction(async (tx) => {
      const current = await tx.user.findUnique({ where: { id } });
      if (
        !current ||
        !current.suspendedUntil ||
        current.suspendedUntil.getTime() <= now.getTime()
      ) {
        throw new ConflictException(
          'Only a user currently suspended because of approved reports can have the suspension lifted.',
        );
      }
      const approvedStrikes = await this.suspension.countStrikes(id, tx);
      const latestApplied = await tx.suspensionHistory.findFirst({
        where: { userId: id, action: 'APPLIED' },
        orderBy: { createdAt: 'desc' },
      });
      const lifted = await tx.user.updateMany({
        where: { id, suspendedUntil: { gt: now } },
        data: { suspendedUntil: null },
      });
      if (lifted.count < 1) {
        throw new ConflictException(
          'Only a user currently suspended because of approved reports can have the suspension lifted.',
        );
      }
      await tx.suspensionHistory.create({
        data: {
          userId: id,
          action: 'REMOVED_EARLY',
          reason: SUSPENSION_REMOVED_EARLY_REASON,
          durationDays: latestApplied?.durationDays ?? null,
          approvedStrikes,
          suspendedUntil: current.suspendedUntil,
          adminId: dto.adminId,
          removedAt: now,
        },
      });
    });
    return this.findOneSelf(id);
  }

  // A user's suspension history, newest first, for an admin. No
  // pagination: history rows are few per user by construction.
  // Only strike suspensions appear — manual status toggles are
  // never recorded (see suspension-history.entity.ts).
  async suspensionHistory(id: string, adminId: string): Promise<SuspensionHistoryEntity[]> {
    const user = await this.prisma.user.findUnique({ where: { id } });
    if (!user) {
      throw new NotFoundException(`User "${id}" was not found.`);
    }
    await this.requireAdmin(adminId);
    const rows = await this.prisma.suspensionHistory.findMany({
      where: { userId: id },
      orderBy: { createdAt: 'desc' },
    });
    return rows.map(toSuspensionHistoryEntity);
  }

  // The admin check for the lift / history paths: the
  // caller-supplied adminId must name an existing user whose role
  // is admin. Anything else is a 403. Id-based identity, NOT
  // authentication — see the caveat in SettingsService.
  private async requireAdmin(adminId: string): Promise<void> {
    const admin = await this.prisma.user.findUnique({
      where: { id: adminId },
      include: { role: true },
    });
    if (!admin || admin.role.role !== 'admin') {
      throw new ForbiddenException('Only admins can perform this action.');
    }
  }

  async remove(id: string): Promise<UserEntity> {
    const user = await this.findOne(id);
    // The provider row (if any) is deleted automatically by the database.
    await this.prisma.user.delete({ where: { id } });
    return user;
  }
}
