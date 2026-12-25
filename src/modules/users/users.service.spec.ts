import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  NotFoundException,
  UnauthorizedException,
} from '@nestjs/common';
import * as bcrypt from 'bcryptjs';
import { UsersService } from './users.service.js';
import { updateUserSchema } from './dto/update-user.dto.js';
import { createUserSchema } from './dto/create-user.dto.js';
import { ProviderServicesService } from '../provider-services/provider-services.service.js';
import type { PrismaService } from '../../prisma/prisma.service.js';
import type { WalletsService } from '../wallets/wallets.service.js';

// A fake PrismaService: every database method is a vi.fn() the test
// controls. No real database is touched.
function makePrismaMock() {
  return {
    user: {
      findUnique: vi.fn(),
      findUniqueOrThrow: vi.fn(),
      findMany: vi.fn(),
      create: vi.fn(),
      update: vi.fn(),
      updateMany: vi.fn(),
      delete: vi.fn(),
    },
    role: { findUnique: vi.fn() },
    provider: { findUnique: vi.fn(), update: vi.fn() },
    userReport: { count: vi.fn().mockResolvedValue(0) },
    suspensionHistory: {
      create: vi.fn(),
      findMany: vi.fn().mockResolvedValue([]),
      findFirst: vi.fn().mockResolvedValue(null),
    },
    platformSettings: { findUnique: vi.fn().mockResolvedValue(null), upsert: vi.fn() },
    $transaction: vi.fn(),
  };
}

function makeWalletsMock() {
  return { createForProvider: vi.fn().mockResolvedValue({ balance: 100 }) };
}

const roleRow = { id: 'role-provider', role: 'provider', status: 'ACTIVE' };

function userRow(overrides: Record<string, unknown> = {}) {
  return {
    id: 'user-1',
    name: 'Rafiq Ahmed',
    phone: '0300-2222222',
    password: 'hashed',
    roleId: 'role-provider',
    status: 'ACTIVE',
    suspendedUntil: null,
    lastStrikeResetAt: null,
    createdAt: new Date(),
    updatedAt: new Date(),
    role: roleRow,
    provider: {
      id: 'provider-1',
      userId: 'user-1',
      profilePic: '',
      about: '',
      photos: [],
      address: 'Depalpur',
      lat: 30.66,
      lng: 73.65,
      locationName: 'Depalpur',
      visitCharges: 0,
      priceMin: 0,
      priceMax: 0,
      availability: {},
    },
    ...overrides,
  };
}

describe('UsersService', () => {
  it('register: rejects a phone number that is already taken', async () => {
    const prisma = makePrismaMock();
    prisma.user.findUnique.mockResolvedValue(userRow());
    const service = new UsersService(prisma as unknown as PrismaService);

    await expect(
      service.register({ name: 'New', phone: '0300-2222222', password: 'secret1', role: 'seeker' }),
    ).rejects.toBeInstanceOf(ConflictException);
  });

  it('register: creates the user and a provider row, then the wallet via WalletsService, without the password in the result', async () => {
    const prisma = makePrismaMock();
    prisma.user.findUnique.mockResolvedValue(null);
    prisma.role.findUnique.mockResolvedValue(roleRow);
    prisma.user.create.mockImplementation(async ({ data }: { data: Record<string, unknown> }) =>
      userRow({ name: data.name, phone: data.phone, password: data.password }),
    );
    prisma.user.findUniqueOrThrow.mockResolvedValue(
      userRow({ provider: { ...userRow().provider, tokenWallet: { balance: 100 } } }),
    );
    const wallets = makeWalletsMock();
    const service = new UsersService(
      prisma as unknown as PrismaService,
      undefined,
      undefined,
      wallets as unknown as WalletsService,
    );

    const created = await service.register({
      name: 'Rafiq Ahmed',
      phone: '0300-2222222',
      password: 'secret1',
      role: 'provider',
    });

    expect(created).not.toHaveProperty('password');
    expect(created.role).toBe('provider');
    expect(prisma.user.create).toHaveBeenCalledOnce();
    expect(prisma.$transaction).not.toHaveBeenCalled();
    const createArg = prisma.user.create.mock.calls[0][0] as { data: Record<string, unknown> };
    expect(createArg.data.provider).toBeDefined();
    // The wallet is no longer created inline: WalletsService owns it
    // (and credits the welcome bonus through the ledger).
    expect(JSON.stringify(createArg.data)).not.toContain('tokenWallet');
    expect(wallets.createForProvider).toHaveBeenCalledWith('provider-1');
  });

  it('register: a seeker gets no wallet', async () => {
    const prisma = makePrismaMock();
    prisma.user.findUnique.mockResolvedValue(null);
    prisma.role.findUnique.mockResolvedValue({ id: 'role-seeker', role: 'seeker', status: 'ACTIVE' });
    prisma.user.create.mockResolvedValue(
      userRow({ roleId: 'role-seeker', role: { id: 'role-seeker', role: 'seeker', status: 'ACTIVE' }, provider: null }),
    );
    const wallets = makeWalletsMock();
    const service = new UsersService(prisma as unknown as PrismaService, undefined, undefined, wallets as unknown as WalletsService);

    const created = await service.register({ name: 'Ayesha', phone: '0300-1111111', password: 'secret1', role: 'seeker' });

    expect(created.role).toBe('seeker');
    expect(wallets.createForProvider).not.toHaveBeenCalled();
  });

  it('register: phone numbers in the name and about are masked', async () => {
    const prisma = makePrismaMock();
    prisma.user.findUnique.mockResolvedValue(null);
    prisma.role.findUnique.mockResolvedValue(roleRow);
    prisma.user.create.mockImplementation(async ({ data }: { data: Record<string, unknown> }) => userRow({ name: data.name }));
    prisma.user.findUniqueOrThrow.mockResolvedValue(userRow());
    const service = new UsersService(prisma as unknown as PrismaService, undefined, undefined, makeWalletsMock() as unknown as WalletsService);

    await service.register({
      name: 'Rafiq 03001234567',
      phone: '0300-2222222',
      password: 'secret1',
      role: 'provider',
      providerListing: { about: 'Call 0300 123 4567 anytime', lat: 30.66, lng: 73.65 },
    } as never);

    const data = prisma.user.create.mock.calls[0][0].data as {
      name: string;
      provider: { create: { about: string } };
    };
    expect(data.name).not.toContain('03001234567');
    expect(data.name).toContain('Rafiq');
    expect(data.provider.create.about).not.toMatch(/0300 123 4567/);
  });

  it('register: creates user, provider row, wallet and profile rows in one transaction when serviceProfile is present', async () => {
    const prisma = makePrismaMock();
    prisma.user.findUnique
      .mockResolvedValueOnce(null)
      .mockResolvedValue(userRow());
    prisma.role.findUnique.mockResolvedValue(roleRow);
    prisma.user.create.mockImplementation(async ({ data }: { data: Record<string, unknown> }) =>
      userRow({ name: data.name, phone: data.phone, password: data.password }),
    );
    prisma.$transaction.mockImplementation((cb: (tx: unknown) => unknown) => cb(prisma));
    const providerServices = {
      validateAssignments: vi.fn().mockResolvedValue(undefined),
      createProfileRows: vi.fn().mockResolvedValue([]),
    };
    const wallets = makeWalletsMock();
    const service = new UsersService(
      prisma as unknown as PrismaService,
      undefined,
      providerServices as unknown as ProviderServicesService,
      wallets as unknown as WalletsService,
    );
    const assignments = [
      {
        categoryId: '22222222-2222-4222-8222-222222222222',
        subcategoryIds: ['77777777-7777-4777-8777-777777777777'],
        isPrimary: true,
      },
    ];
    const listing = {
      about: 'Fan wiring',
      address: 'Depalpur main bazaar',
      lat: 30.66,
      lng: 73.65,
      locationName: 'Depalpur',
      visitCharges: 200,
      priceMin: 1000,
      priceMax: 3000,
      availability: { days: ['Mon'], hours: '9-5' },
      photos: [] as string[],
    };

    const created = await service.register({
      name: 'Rafiq Ahmed',
      phone: '0300-2222222',
      password: 'secret1',
      role: 'provider',
      serviceProfile: { assignments },
      providerListing: listing,
    });

    expect(created).not.toHaveProperty('password');
    expect(created.providerId).toBe('provider-1');
    expect(providerServices.validateAssignments).toHaveBeenCalledWith(assignments);
    expect(prisma.$transaction).toHaveBeenCalledOnce();
    expect(providerServices.createProfileRows).toHaveBeenCalledOnce();
    const profileArg = providerServices.createProfileRows.mock.calls[0] as unknown[];
    expect(profileArg[1]).toBe('provider-1');
    expect(profileArg[2]).toEqual(assignments);
    expect(profileArg[3]).toEqual({ alreadyValidated: true });
    // The wallet is created inside the same transaction.
    expect(wallets.createForProvider).toHaveBeenCalledWith('provider-1', prisma);
  });

  it('register: a failing profile write rejects the whole registration (nothing persists)', async () => {
    const prisma = makePrismaMock();
    prisma.user.findUnique.mockResolvedValue(null);
    prisma.role.findUnique.mockResolvedValue(roleRow);
    prisma.user.create.mockImplementation(async ({ data }: { data: Record<string, unknown> }) =>
      userRow({ name: data.name, phone: data.phone, password: data.password }),
    );
    prisma.$transaction.mockImplementation((cb: (tx: unknown) => unknown) => cb(prisma));
    const providerServices = {
      validateAssignments: vi.fn().mockResolvedValue(undefined),
      createProfileRows: vi
        .fn()
        .mockRejectedValue(new BadRequestException('Bad profile.')),
    };
    const service = new UsersService(
      prisma as unknown as PrismaService,
      undefined,
      providerServices as unknown as ProviderServicesService,
    );

    await expect(
      service.register({
        name: 'Rafiq Ahmed',
        phone: '0300-2222222',
        password: 'secret1',
        role: 'provider',
        serviceProfile: {
          assignments: [
            {
              categoryId: '22222222-2222-4222-8222-222222222222',
              subcategoryIds: ['77777777-7777-4777-8777-777777777777'],
              isPrimary: true,
            },
          ],
        },
        providerListing: {
          about: 'Fan wiring',
          address: 'Depalpur',
          lat: 30.66,
          lng: 73.65,
          locationName: 'Depalpur',
          visitCharges: 200,
          priceMin: 1000,
          priceMax: 3000,
          photos: [],
        },
      }),
    ).rejects.toBeInstanceOf(BadRequestException);
    // The write ran inside the transaction, so the real
    // transaction rolls the user create back with it; the mock
    // only proves the failure propagates out of register.
    expect(prisma.$transaction).toHaveBeenCalledOnce();
  });

  it('register: rejects a serviceProfile for a non-provider, before any transaction', async () => {
    const prisma = makePrismaMock();
    prisma.user.findUnique.mockResolvedValue(null);
    prisma.role.findUnique.mockResolvedValue({
      id: 'role-seeker',
      role: 'seeker',
      status: 'ACTIVE',
    });
    const service = new UsersService(prisma as unknown as PrismaService);

    await expect(
      service.register({
        name: 'Ayesha',
        phone: '0300-1111111',
        password: 'secret1',
        role: 'seeker',
        serviceProfile: {
          assignments: [
            {
              categoryId: '22222222-2222-4222-8222-222222222222',
              subcategoryIds: ['77777777-7777-4777-8777-777777777777'],
              isPrimary: true,
            },
          ],
        },
      }),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(prisma.$transaction).not.toHaveBeenCalled();
    expect(prisma.user.create).not.toHaveBeenCalled();
  });

  it('register schema: serviceProfile follows the PUT profile rules and is provider-only', () => {
    const base = {
      name: 'Rafiq Ahmed',
      phone: '0300-2222222',
      password: 'secret1',
      role: 'provider' as const,
    };
    const good = {
      categoryId: '22222222-2222-4222-8222-222222222222',
      subcategoryIds: ['77777777-7777-4777-8777-777777777777'],
      isPrimary: true,
    };
    const listing = {
      about: 'About',
      address: 'Depalpur',
      lat: 30.66,
      lng: 73.65,
      locationName: 'Depalpur',
      priceMin: 1000,
      priceMax: 3000,
    };
    expect(
      createUserSchema.safeParse({
        ...base,
        serviceProfile: { assignments: [good] },
        providerListing: listing,
      }).success,
    ).toBe(true);
    expect(
      createUserSchema.safeParse({
        ...base,
        role: 'seeker',
        serviceProfile: { assignments: [good] },
      }).success,
    ).toBe(false);
    expect(
      createUserSchema.safeParse({
        ...base,
        serviceProfile: { assignments: [{ ...good, isPrimary: false }] },
      }).success,
    ).toBe(false);
    expect(createUserSchema.safeParse(base).success).toBe(true);
    // Signup location must be real: missing or 0,0 coords fail,
    // and the removed area/price-unit fields are stripped.
    const { lat: _lat, lng: _lng, ...noCoords } = listing;
    expect(
      createUserSchema.safeParse({
        ...base,
        serviceProfile: { assignments: [good] },
        providerListing: noCoords,
      }).success,
    ).toBe(false);
    expect(
      createUserSchema.safeParse({
        ...base,
        serviceProfile: { assignments: [good] },
        providerListing: { ...listing, lat: 0, lng: 0 },
      }).success,
    ).toBe(false);
    const stripped = createUserSchema.parse({
      ...base,
      providerListing: {
        ...listing,
        serviceAreaId: 'dddddddd-dddd-4ddd-8ddd-dddddddddddd',
        priceUnit: 'PER_HOUR',
      },
    });
    expect(stripped.providerListing).not.toHaveProperty('serviceAreaId');
    expect(stripped.providerListing).not.toHaveProperty('priceUnit');
    expect(stripped.providerListing?.locationName).toBe('Depalpur');
  });

  it('login: rejects a wrong password', async () => {
    const prisma = makePrismaMock();
    const hash = await bcrypt.hash('correct-password', 10);
    prisma.user.findUnique.mockResolvedValue(userRow({ password: hash }));
    const service = new UsersService(prisma as unknown as PrismaService);

    await expect(
      service.login({ phone: '0300-2222222', password: 'wrong-password' }),
    ).rejects.toBeInstanceOf(UnauthorizedException);
  });

  it('login: returns the user for the right password', async () => {
    const prisma = makePrismaMock();
    const hash = await bcrypt.hash('correct-password', 10);
    prisma.user.findUnique.mockResolvedValue(userRow({ password: hash }));
    const service = new UsersService(prisma as unknown as PrismaService);

    const loggedIn = await service.login({ phone: '0300-2222222', password: 'correct-password' });

    expect(loggedIn.name).toBe('Rafiq Ahmed');
    expect(loggedIn).not.toHaveProperty('password');
    expect(loggedIn.providerId).toBe('provider-1');
  });

  it('login: returns a null providerId for a seeker with no provider row', async () => {
    const prisma = makePrismaMock();
    const hash = await bcrypt.hash('correct-password', 10);
    prisma.user.findUnique.mockResolvedValue(
      userRow({ password: hash, role: { id: 'role-seeker', role: 'seeker', status: 'ACTIVE' }, provider: null }),
    );
    const service = new UsersService(prisma as unknown as PrismaService);

    const loggedIn = await service.login({ phone: '0300-1111111', password: 'correct-password' });

    expect(loggedIn.providerId).toBeNull();
  });

  it('login: a strike-suspended seeker is denied with the 403 denial shape', async () => {
    const prisma = makePrismaMock();
    const hash = await bcrypt.hash('correct-password', 10);
    const until = new Date(Date.now() + 60_000);
    prisma.user.findUnique.mockResolvedValue(
      userRow({
        password: hash,
        role: { id: 'role-seeker', role: 'seeker', status: 'ACTIVE' },
        provider: null,
        suspendedUntil: until,
        lastStrikeResetAt: null,
      }),
    );
    prisma.userReport.count.mockResolvedValue(3);
    const service = new UsersService(prisma as unknown as PrismaService);

    const error = await service
      .login({ phone: '0300-1111111', password: 'correct-password' })
      .catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(ForbiddenException);
    const response = (error as ForbiddenException).getResponse() as Record<string, unknown>;
    expect(response.message).toBe('This account is suspended because of approved reports.');
    expect(response.code).toBe('ACCOUNT_SUSPENDED');
    expect(response.reason).toBe('STRIKE_SUSPENSION');
    expect(response.suspendedUntil).toBe(until.toISOString());
    expect(response.suspensionDurationDays).toBe(7);
    expect(response.approvedStrikes).toBe(3);
    expect(prisma.user.update).not.toHaveBeenCalled();
  });

  it('login: an expired suspension is cleared at login, and a provider is never reported suspended', async () => {
    const prisma = makePrismaMock();
    const hash = await bcrypt.hash('correct-password', 10);
    const expiredUntil = new Date(Date.now() - 1000);
    prisma.user.update.mockResolvedValue({});
    const service = new UsersService(prisma as unknown as PrismaService);

    prisma.user.findUnique.mockResolvedValue(
      userRow({
        password: hash,
        role: { id: 'role-seeker', role: 'seeker', status: 'ACTIVE' },
        provider: null,
        suspendedUntil: expiredUntil,
        lastStrikeResetAt: null,
      }),
    );
    const seeker = await service.login({ phone: '0300-1111111', password: 'correct-password' });
    expect(seeker.isSuspended).toBe(false);
    expect(seeker.suspendedUntil).toBeNull();
    expect(prisma.user.update).toHaveBeenCalledWith({
      where: { id: 'user-1' },
      data: { suspendedUntil: null, lastStrikeResetAt: expiredUntil },
    });

    prisma.user.findUnique.mockResolvedValue(
      userRow({ password: hash, suspendedUntil: new Date(Date.now() + 60_000) }),
    );
    const provider = await service.login({ phone: '0300-2222222', password: 'correct-password' });
    expect(provider.isSuspended).toBe(false);
  });

  it('update: rejects an unknown user and a phone taken by someone else', async () => {
    const prisma = makePrismaMock();
    prisma.user.findUnique.mockResolvedValue(null);
    const service = new UsersService(prisma as unknown as PrismaService);

    await expect(service.update('missing', { name: 'New' })).rejects.toBeInstanceOf(
      NotFoundException,
    );

    // Answer lookups by what is asked for: the target by id, the
    // phone clash by phone (findOne's strike-count lookup also
    // goes through findUnique, by id, and gets the target row).
    prisma.user.findUnique.mockImplementation(
      async ({ where }: { where: { id?: string; phone?: string } }) => {
        if (where.phone === '0300-3333333') {
          return userRow({ id: 'user-2', phone: '0300-3333333' });
        }
        if (where.id === 'user-1') return userRow();
        return null;
      },
    );
    await expect(service.update('user-1', { phone: '0300-3333333' })).rejects.toBeInstanceOf(
      ConflictException,
    );
  });

  // Status-change guard: `actorId` is the caller-supplied identity
  // (there is no auth layer yet). The lookup below answers by id,
  // so the guard's presence / existence / authorisation checks can
  // be exercised without sequencing mockResolvedValueOnce calls:
  // target, actor and final re-read all go through findUnique.
  function guardPrismaMock() {
    const prisma = makePrismaMock();
    prisma.user.findUnique.mockImplementation(
      async ({ where }: { where: { id?: string; phone?: string } }) => {
        if (where.id === 'admin-1') {
          return userRow({
            id: 'admin-1',
            role: { id: 'role-admin', role: 'admin', status: 'ACTIVE' },
          });
        }
        if (where.id === 'user-1') return userRow();
        if (where.id === 'user-2') return userRow({ id: 'user-2' });
        return null;
      },
    );
    prisma.user.update.mockImplementation(
      async ({ data }: { data: Record<string, unknown> }) => userRow({ ...data }),
    );
    return prisma;
  }

  it('update: self-toggling ACTIVE to SUSPENDED succeeds and writes the status', async () => {
    const prisma = guardPrismaMock();
    const service = new UsersService(prisma as unknown as PrismaService);

    await service.update('user-1', { status: 'SUSPENDED', actorId: 'user-1' });

    expect(prisma.user.update).toHaveBeenCalledOnce();
    const updateArg = prisma.user.update.mock.calls[0][0] as {
      data: Record<string, unknown>;
    };
    expect(updateArg.data.status).toBe('SUSPENDED');
    expect(updateArg.data).not.toHaveProperty('actorId');
  });

  it('update: self-toggling SUSPENDED back to ACTIVE succeeds', async () => {
    const prisma = guardPrismaMock();
    prisma.user.findUnique.mockImplementation(
      async ({ where }: { where: { id?: string; phone?: string } }) => {
        if (where.id === 'user-1') return userRow({ status: 'SUSPENDED' });
        return null;
      },
    );
    const service = new UsersService(prisma as unknown as PrismaService);

    await service.update('user-1', { status: 'ACTIVE', actorId: 'user-1' });

    expect(prisma.user.update).toHaveBeenCalledOnce();
    const updateArg = prisma.user.update.mock.calls[0][0] as {
      data: Record<string, unknown>;
    };
    expect(updateArg.data.status).toBe('ACTIVE');
  });

  it('update: an admin toggling anyone else succeeds', async () => {
    const prisma = guardPrismaMock();
    const service = new UsersService(prisma as unknown as PrismaService);

    await service.update('user-1', { status: 'SUSPENDED', actorId: 'admin-1' });

    expect(prisma.user.update).toHaveBeenCalledOnce();
    const updateArg = prisma.user.update.mock.calls[0][0] as {
      data: Record<string, unknown>;
    };
    expect(updateArg.data.status).toBe('SUSPENDED');
  });

  it('update: another non-admin user toggling someone else is forbidden and writes nothing', async () => {
    const prisma = guardPrismaMock();
    const service = new UsersService(prisma as unknown as PrismaService);

    await expect(
      service.update('user-1', { status: 'SUSPENDED', actorId: 'user-2' }),
    ).rejects.toBeInstanceOf(ForbiddenException);
    expect(prisma.user.update).not.toHaveBeenCalled();
  });

  it('update: a status change without actorId is forbidden and writes nothing', async () => {
    const prisma = guardPrismaMock();
    const service = new UsersService(prisma as unknown as PrismaService);

    await expect(service.update('user-1', { status: 'SUSPENDED' })).rejects.toBeInstanceOf(
      ForbiddenException,
    );
    expect(prisma.user.update).not.toHaveBeenCalled();
  });

  it('update: a status change naming an unknown actor is a 404 and writes nothing', async () => {
    const prisma = guardPrismaMock();
    const service = new UsersService(prisma as unknown as PrismaService);

    await expect(
      service.update('user-1', { status: 'SUSPENDED', actorId: 'missing-actor' }),
    ).rejects.toBeInstanceOf(NotFoundException);
    expect(prisma.user.update).not.toHaveBeenCalled();
  });

  it('update: a status change for an unknown target is a 404 and writes nothing', async () => {
    const prisma = guardPrismaMock();
    const service = new UsersService(prisma as unknown as PrismaService);

    await expect(
      service.update('missing', { status: 'SUSPENDED', actorId: 'admin-1' }),
    ).rejects.toBeInstanceOf(NotFoundException);
    expect(prisma.user.update).not.toHaveBeenCalled();
  });

  it('update: a non-status update without actorId still works and never writes actorId', async () => {
    const prisma = guardPrismaMock();
    const service = new UsersService(prisma as unknown as PrismaService);

    await service.update('user-1', { name: 'New Name' });

    expect(prisma.user.update).toHaveBeenCalledOnce();
    const updateArg = prisma.user.update.mock.calls[0][0] as {
      data: Record<string, unknown>;
    };
    expect(updateArg.data.name).toBe('New Name');
    expect(updateArg.data).not.toHaveProperty('status');
    expect(updateArg.data).not.toHaveProperty('actorId');
  });

  it('updateUserSchema: an invalid status is rejected, actorId must be a UUID when present', () => {
    expect(updateUserSchema.safeParse({ status: 'BANNED' }).success).toBe(false);
    expect(updateUserSchema.safeParse({ status: 'SUSPENDED', actorId: 'not-a-uuid' }).success).toBe(
      false,
    );
    expect(
      updateUserSchema.safeParse({
        status: 'SUSPENDED',
        actorId: '11111111-1111-4111-8111-111111111111',
      }).success,
    ).toBe(true);
    expect(updateUserSchema.safeParse({ name: 'New Name' }).success).toBe(true);
  });

  it('login: the denial carries the configured suspension duration, and a manual SUSPENDED status never denies login', async () => {
    const prisma = makePrismaMock();
    const hash = await bcrypt.hash('correct-password', 10);
    const until = new Date(Date.now() + 60_000);
    prisma.platformSettings.findUnique.mockResolvedValue({
      suspensionDurationDays: 14,
      contactVisibilityDays: 30,
      updatedAt: new Date(),
      updatedBy: 'admin-1',
    });
    prisma.user.findUnique.mockResolvedValue(
      userRow({
        password: hash,
        role: { id: 'role-seeker', role: 'seeker', status: 'ACTIVE' },
        provider: null,
        suspendedUntil: until,
        lastStrikeResetAt: null,
      }),
    );
    const service = new UsersService(prisma as unknown as PrismaService);

    const error = await service
      .login({ phone: '0300-1111111', password: 'correct-password' })
      .catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(ForbiddenException);
    expect(
      ((error as ForbiddenException).getResponse() as Record<string, unknown>)
        .suspensionDurationDays,
    ).toBe(14);

    // Same seeker, manual status SUSPENDED, no strike window:
    // login succeeds — the availability toggle must not trap anyone.
    prisma.user.findUnique.mockResolvedValue(
      userRow({
        password: hash,
        role: { id: 'role-seeker', role: 'seeker', status: 'ACTIVE' },
        provider: null,
        status: 'SUSPENDED',
        suspendedUntil: null,
        lastStrikeResetAt: null,
      }),
    );
    const loggedIn = await service.login({ phone: '0300-1111111', password: 'correct-password' });
    expect(loggedIn.isSuspended).toBe(false);
    expect(loggedIn.approvedStrikes).toBe(0);
  });

  it('findOne: carries the computed strike count, and stays ungated for a suspended seeker', async () => {
    const prisma = makePrismaMock();
    const until = new Date(Date.now() + 60_000);
    prisma.user.findUnique.mockResolvedValue(
      userRow({
        role: { id: 'role-seeker', role: 'seeker', status: 'ACTIVE' },
        provider: null,
        suspendedUntil: until,
        lastStrikeResetAt: null,
      }),
    );
    prisma.userReport.count.mockResolvedValue(3);
    const service = new UsersService(prisma as unknown as PrismaService);

    const found = await service.findOne('user-1');

    expect(found.isSuspended).toBe(true);
    expect(found.approvedStrikes).toBe(3);
    expect(found.suspendedUntil).toEqual(until);
  });

  it('liftSuspension: lifts in one transaction, records REMOVED_EARLY, and preserves the strike count', async () => {
    const prisma = makePrismaMock();
    const adminId = '44444444-4444-4444-8444-444444444444';
    const until = new Date(Date.now() + 60_000);
    const seeker = userRow({
      role: { id: 'role-seeker', role: 'seeker', status: 'ACTIVE' },
      provider: null,
      suspendedUntil: until,
      lastStrikeResetAt: null,
    });
    // The final findOne re-read (4th lookup) sees the lifted row;
    // earlier lookups see the suspended row.
    let lookups = 0;
    prisma.user.findUnique.mockImplementation(async ({ where }: { where: { id: string } }) => {
      lookups += 1;
      if (where.id === adminId) {
        return userRow({ id: adminId, role: { id: 'role-admin', role: 'admin', status: 'ACTIVE' } });
      }
      if (lookups >= 4) {
        return { ...seeker, suspendedUntil: null };
      }
      return seeker;
    });
    prisma.userReport.count.mockResolvedValue(3);
    prisma.suspensionHistory.findFirst.mockResolvedValue({
      id: 'history-1',
      durationDays: 7,
    });
    prisma.user.updateMany.mockResolvedValue({ count: 1 });
    prisma.suspensionHistory.create.mockResolvedValue({ id: 'history-2' });
    prisma.$transaction.mockImplementation((cb: (tx: unknown) => unknown) => cb(prisma));
    const service = new UsersService(prisma as unknown as PrismaService);

    const lifted = await service.liftSuspension('user-1', { adminId });

    expect(lifted.isSuspended).toBe(false);
    expect(lifted.suspendedUntil).toBeNull();
    expect(prisma.user.updateMany).toHaveBeenCalledWith({
      where: { id: 'user-1', suspendedUntil: { gt: expect.any(Date) } },
      data: { suspendedUntil: null },
    });
    expect(prisma.suspensionHistory.create).toHaveBeenCalledWith({
      data: {
        userId: 'user-1',
        action: 'REMOVED_EARLY',
        reason: 'SUSPENSION_REMOVED_EARLY',
        durationDays: 7,
        approvedStrikes: 3,
        suspendedUntil: until,
        adminId,
        removedAt: expect.any(Date),
      },
    });
    // The lift never touches lastStrikeResetAt or status.
    const updateArg = prisma.user.updateMany.mock.calls[0][0] as {
      data: Record<string, unknown>;
    };
    expect(updateArg.data).not.toHaveProperty('lastStrikeResetAt');
    expect(updateArg.data).not.toHaveProperty('status');
  });

  it('liftSuspension: 404s on an unknown user, 403s a non-admin, and 409s when not strike-suspended', async () => {
    const prisma = makePrismaMock();
    const adminId = '44444444-4444-4444-8444-444444444444';
    const service = new UsersService(prisma as unknown as PrismaService);

    prisma.user.findUnique.mockResolvedValue(null);
    await expect(service.liftSuspension('missing', { adminId })).rejects.toBeInstanceOf(
      NotFoundException,
    );

    prisma.user.findUnique.mockImplementation(async ({ where }: { where: { id: string } }) => {
      if (where.id === adminId) {
        return userRow({
          id: adminId,
          role: { id: 'role-seeker', role: 'seeker', status: 'ACTIVE' },
          provider: null,
        });
      }
      return userRow({
        role: { id: 'role-seeker', role: 'seeker', status: 'ACTIVE' },
        provider: null,
        suspendedUntil: new Date(Date.now() + 60_000),
        lastStrikeResetAt: null,
      });
    });
    await expect(service.liftSuspension('user-1', { adminId })).rejects.toBeInstanceOf(
      ForbiddenException,
    );

    // Admin, but no active strike suspension (manual SUSPENDED only).
    prisma.user.findUnique.mockImplementation(async ({ where }: { where: { id: string } }) => {
      if (where.id === adminId) {
        return userRow({ id: adminId, role: { id: 'role-admin', role: 'admin', status: 'ACTIVE' } });
      }
      return userRow({
        role: { id: 'role-seeker', role: 'seeker', status: 'ACTIVE' },
        provider: null,
        status: 'SUSPENDED',
        suspendedUntil: null,
        lastStrikeResetAt: null,
      });
    });
    await expect(service.liftSuspension('user-1', { adminId })).rejects.toBeInstanceOf(
      ConflictException,
    );
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });

  it('suspensionHistory: returns newest first for an admin, and 403s a non-admin', async () => {
    const prisma = makePrismaMock();
    const adminId = '44444444-4444-4444-8444-444444444444';
    prisma.user.findUnique.mockImplementation(async ({ where }: { where: { id: string } }) => {
      if (where.id === adminId) {
        return userRow({ id: adminId, role: { id: 'role-admin', role: 'admin', status: 'ACTIVE' } });
      }
      return userRow();
    });
    const rows = [
      {
        id: 'h2',
        userId: 'user-1',
        action: 'EXPIRED',
        reason: 'SUSPENSION_EXPIRED',
        durationDays: null,
        approvedStrikes: 3,
        suspendedUntil: new Date('2026-12-01T00:00:00.000Z'),
        adminId: null,
        removedAt: null,
        createdAt: new Date('2026-12-08T00:00:00.000Z'),
      },
      {
        id: 'h1',
        userId: 'user-1',
        action: 'APPLIED',
        reason: 'AUTOMATIC_SUSPENSION_3_STRIKES',
        durationDays: 7,
        approvedStrikes: 3,
        suspendedUntil: new Date('2026-12-08T00:00:00.000Z'),
        adminId,
        removedAt: null,
        createdAt: new Date('2026-12-01T00:00:00.000Z'),
      },
    ];
    prisma.suspensionHistory.findMany.mockResolvedValue(rows);
    const service = new UsersService(prisma as unknown as PrismaService);

    const history = await service.suspensionHistory('user-1', adminId);

    expect(history.map((row) => row.id)).toEqual(['h2', 'h1']);
    expect(history[0].action).toBe('EXPIRED');
    expect(prisma.suspensionHistory.findMany).toHaveBeenCalledWith({
      where: { userId: 'user-1' },
      orderBy: { createdAt: 'desc' },
    });

    prisma.user.findUnique.mockResolvedValue(
      userRow({
        role: { id: 'role-seeker', role: 'seeker', status: 'ACTIVE' },
        provider: null,
      }),
    );
    await expect(service.suspensionHistory('user-1', 'user-1')).rejects.toBeInstanceOf(
      ForbiddenException,
    );
  });

  it('findAll: carries the real coinBalance for providers, null for seekers/no wallet', async () => {
    const prisma = makePrismaMock();
    const providerRow = userRow();
    (providerRow.provider as Record<string, unknown>).tokenWallet = { balance: 37 };
    const seekerRow = userRow({
      id: 'user-2',
      role: { id: 'role-seeker', role: 'seeker', status: 'ACTIVE' },
      provider: null,
    });
    const noWalletRow = userRow({ id: 'user-3' });
    (noWalletRow.provider as Record<string, unknown>).tokenWallet = null;
    prisma.user.findMany.mockResolvedValue([providerRow, seekerRow, noWalletRow]);
    const service = new UsersService(prisma as unknown as PrismaService);

    const users = await service.findAll();

    expect(users.map((u) => u.coinBalance)).toEqual([37, null, null]);
    expect(users[0].phone).toBe('masked');
    expect(prisma.user.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        include: expect.objectContaining({
          provider: { include: expect.objectContaining({ tokenWallet: { select: { balance: true } } }) },
        }),
      }),
    );
  });
});
