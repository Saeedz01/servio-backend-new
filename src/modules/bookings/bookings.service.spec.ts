import type { BookingStatus } from '@prisma/client';
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  NotFoundException,
} from '@nestjs/common';
import { BookingsService } from './bookings.service.js';
import type { PrismaService } from '../../prisma/prisma.service.js';
import type { ServioGateway } from '../../realtime/servio.gateway.js';
import type { AuthUser } from '../../common/auth/auth-user.js';
import {
  InsufficientCoinsException,
  type WalletsService,
} from '../wallets/wallets.service.js';
import { createBookingSchema } from './dto/create-booking.dto.js';
import {
  MASKED_PHONE,
  isBookingContactVisible,
  toBookingEntity,
} from './entities/booking.entity.js';

// A fake PrismaService: every database method is a vi.fn() the test
// controls. No real database is touched.
function makePrismaMock() {
  return {
    user: { findUnique: vi.fn(), update: vi.fn() },
    service: { findUnique: vi.fn() },
    serviceCategory: { findUnique: vi.fn().mockResolvedValue(null) },
    providerService: { findMany: vi.fn().mockResolvedValue([]) },
    booking: {
      create: vi.fn(),
      findMany: vi.fn(),
      findUnique: vi.fn(),
      findUniqueOrThrow: vi.fn(),
      update: vi.fn(),
      updateMany: vi.fn().mockResolvedValue({ count: 1 }),
    },
    conversation: { create: vi.fn() },
    userReport: { count: vi.fn().mockResolvedValue(0) },
    suspensionHistory: { create: vi.fn() },
    platformSettings: { findUnique: vi.fn().mockResolvedValue(null) },
    $transaction: vi.fn(),
  };
}

// The coin ledger is WalletsService's job (covered by its own spec);
// here we only check that accept charges the right fee in its
// transaction, and what happens when the charge is refused.
function makeWalletsMock() {
  return { charge: vi.fn().mockResolvedValue(75) };
}

function makeService(
  prisma: ReturnType<typeof makePrismaMock>,
  gateway?: ReturnType<typeof makeGatewayMock>,
  wallets: ReturnType<typeof makeWalletsMock> = makeWalletsMock(),
) {
  return new BookingsService(
    prisma as unknown as PrismaService,
    gateway as unknown as ServioGateway | undefined,
    undefined,
    undefined,
    wallets as unknown as WalletsService,
  );
}

function actor(overrides: Partial<AuthUser> = {}): AuthUser {
  return {
    id: 'seeker-1',
    role: 'seeker',
    providerId: null,
    name: 'Ayesha',
    phone: '0300-1111111',
    status: 'ACTIVE',
    ...overrides,
  };
}

const page = { limit: 100, offset: 0 };

function makeGatewayMock() {
  return {
    emitBookingRequested: vi.fn(),
    emitBookingAccepted: vi.fn(),
    emitBookingDeclined: vi.fn(),
  };
}

function bookingRow(overrides: Record<string, unknown> = {}) {
  return {
    id: 'booking-1',
    seekerId: 'seeker-1',
    serviceId: 'service-1',
    categoryId: null,
    address: 'Depalpur',
    lat: 30.66,
    lng: 73.65,
    locationName: 'Depalpur',
    note: 'Fan repair',
    neededAt: new Date(),
    status: 'PENDING' as BookingStatus,
    contactUnlocked: false,
    contactExpiresAt: null,
    leadFeeCoins: 25,
    budgetMax: 8000,
    createdAt: new Date(),
    updatedAt: new Date(),
    seeker: { id: 'seeker-1', name: 'Ayesha', phone: '0300-1111111' },
    service: {
      id: 'service-1',
      providerId: 'provider-1',
      title: 'Fan work',
      description: '',
      priceAmount: 1500,
      visitCharges: 200,
      categoryId: 'cat-1',
      lat: 30.66,
      lng: 73.65,
      locationName: 'Depalpur',
      provider: {
        id: 'provider-1',
        userId: 'provider-user-1',
        user: { id: 'provider-user-1', name: 'Rafiq Ahmed', phone: '0300-2222222' },
      },
    },
    ...overrides,
  };
}

function seekerUser() {
  return {
    id: 'seeker-1',
    suspendedUntil: null,
    lastStrikeResetAt: null,
    role: { id: 'role-seeker', role: 'seeker', status: 'ACTIVE' },
  };
}

describe('BookingsService', () => {
  it('create: masks both phone numbers while the booking is locked', async () => {
    const prisma = makePrismaMock();
    const gateway = makeGatewayMock();
    prisma.user.findUnique.mockResolvedValue(seekerUser());
    prisma.service.findUnique.mockResolvedValue({ id: 'service-1', status: 'ACTIVE' });
    prisma.booking.create.mockResolvedValue(bookingRow());
    const service = makeService(prisma, gateway);

    const created = await service.create({
      seekerId: 'seeker-1',
      serviceId: 'service-1',
      address: 'Depalpur',
      lat: 30.66,
      lng: 73.65,
      locationName: 'Depalpur',
      neededAt: new Date(),
    });

    expect(created.status).toBe('PENDING');
    expect(created.unlockTokenCost).toBe(0);
    expect(created.contactUnlocked).toBe(false);
    expect(created.seeker?.phone).toBe(MASKED_PHONE);
    expect(created.service?.providerPhone).toBe(MASKED_PHONE);
    expect(gateway.emitBookingRequested).toHaveBeenCalledWith(
      'seeker-1',
      'provider-user-1',
      created,
    );
  });

  it('create: rejects a service that is not ACTIVE', async () => {
    const prisma = makePrismaMock();
    const gateway = makeGatewayMock();
    prisma.user.findUnique.mockResolvedValue(seekerUser());
    const service = makeService(prisma, gateway);
    const dto = {
      seekerId: 'seeker-1',
      serviceId: 'service-1',
      address: 'Depalpur',
      lat: 30.66,
      lng: 73.65,
      locationName: 'Depalpur',
      neededAt: new Date(Date.now() + 3600_000),
    };

    for (const status of ['DRAFT', 'INACTIVE']) {
      prisma.service.findUnique.mockResolvedValue({ id: 'service-1', status });
      await expect(service.create(dto)).rejects.toBeInstanceOf(BadRequestException);
    }

    expect(prisma.booking.create).not.toHaveBeenCalled();
    expect(gateway.emitBookingRequested).not.toHaveBeenCalled();
  });

  it('create: a suspended seeker gets a 403 carrying suspendedUntil, and an expired suspension lets the booking through', async () => {
    const prisma = makePrismaMock();
    const gateway = makeGatewayMock();
    const until = new Date(Date.now() + 60_000);
    prisma.user.findUnique.mockResolvedValue({
      ...seekerUser(),
      suspendedUntil: until,
    });
    const service = makeService(prisma, gateway);
    const dto = {
      seekerId: 'seeker-1',
      serviceId: 'service-1',
      address: 'Depalpur',
      lat: 30.66,
      lng: 73.65,
      locationName: 'Depalpur',
      neededAt: new Date(Date.now() + 3600_000),
    };

    try {
      await service.create(dto);
      expect.unreachable('a suspended seeker should not create a booking');
    } catch (error) {
      expect(error).toBeInstanceOf(ForbiddenException);
      const response = (error as ForbiddenException).getResponse() as Record<string, unknown>;
      expect(response.suspendedUntil).toBe(until.toISOString());
    }
    expect(prisma.booking.create).not.toHaveBeenCalled();

    prisma.user.findUnique.mockResolvedValue({
      ...seekerUser(),
      suspendedUntil: new Date(Date.now() - 1000),
    });
    prisma.service.findUnique.mockResolvedValue({ id: 'service-1', status: 'ACTIVE' });
    prisma.booking.create.mockResolvedValue(bookingRow());
    const created = await service.create(dto);
    expect(created.status).toBe('PENDING');
    expect(prisma.user.update).toHaveBeenCalledWith({
      where: { id: 'seeker-1' },
      data: { suspendedUntil: null, lastStrikeResetAt: expect.any(Date) },
    });
  });

  it('create: stores budgetMax and the lead fee priced from it, and masks contact details in the note', async () => {
    const prisma = makePrismaMock();
    prisma.user.findUnique.mockResolvedValue(seekerUser());
    prisma.service.findUnique.mockResolvedValue({ id: 'service-1', status: 'ACTIVE', categoryId: 'cat-1' });
    prisma.booking.create.mockImplementation(async ({ data }: { data: Record<string, unknown> }) =>
      bookingRow({ ...data, categoryId: null }),
    );
    const service = makeService(prisma);

    const created = await service.create({
      seekerId: 'seeker-1',
      serviceId: 'service-1',
      address: 'Depalpur',
      lat: 30.66,
      lng: 73.65,
      locationName: 'Depalpur',
      neededAt: new Date(),
      budgetMax: 8000,
      note: 'Fan repair, call me on 03001234567',
    });

    const data = prisma.booking.create.mock.calls[0][0].data as Record<string, unknown>;
    // 8000 PKR falls in the default "up to 15000" tier: 25 coins.
    expect(data.budgetMax).toBe(8000);
    expect(data.leadFeeCoins).toBe(25);
    expect(data.note).not.toContain('03001234567');
    expect(created.leadFeeCoins).toBe(25);
    expect(created.budgetMax).toBe(8000);
    expect(prisma.serviceCategory.findUnique).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: 'cat-1' } }),
    );
  });

  it('accept: claims the pending booking, charges the lead fee, unlocks, and creates the conversation', async () => {
    const prisma = makePrismaMock();
    const gateway = makeGatewayMock();
    const wallets = makeWalletsMock();
    prisma.booking.findUnique.mockResolvedValue(bookingRow());
    prisma.booking.update.mockResolvedValue(bookingRow({ status: 'ACCEPTED', contactUnlocked: true }));
    prisma.conversation.create.mockResolvedValue({ id: 'conversation-1' });
    prisma.$transaction.mockImplementation((cb: (tx: unknown) => unknown) => cb(prisma));
    const service = makeService(prisma, gateway, wallets);

    const accepted = await service.accept('booking-1', { providerId: 'provider-1' });

    expect(prisma.booking.updateMany).toHaveBeenCalledWith({
      where: { id: 'booking-1', status: 'PENDING' },
      data: { status: 'ACCEPTED' },
    });
    expect(wallets.charge).toHaveBeenCalledTimes(1);
    expect(wallets.charge).toHaveBeenCalledWith(
      prisma,
      'provider-1',
      25,
      'LEAD_FEE',
      expect.objectContaining({ bookingId: 'booking-1' }),
    );
    expect(prisma.conversation.create).toHaveBeenCalledWith({
      data: { bookingId: 'booking-1', seekerId: 'seeker-1', providerId: 'provider-1' },
    });
    expect(accepted.status).toBe('ACCEPTED');
    expect(accepted.contactUnlocked).toBe(true);
    expect(accepted.unlockTokenCost).toBe(25);
    expect(accepted.seeker?.phone).toBe('0300-1111111');
    expect(accepted.service?.providerPhone).toBe('0300-2222222');
    expect(gateway.emitBookingAccepted).toHaveBeenCalledWith(
      'seeker-1',
      'provider-user-1',
      accepted,
    );
  });

  it('accept: a booking stored without a fee is charged the default tier fee', async () => {
    const prisma = makePrismaMock();
    const wallets = makeWalletsMock();
    prisma.booking.findUnique.mockResolvedValue(bookingRow({ leadFeeCoins: 0 }));
    prisma.booking.update.mockImplementation(async ({ data }: { data: Record<string, unknown> }) =>
      bookingRow({ status: 'ACCEPTED', ...data }),
    );
    prisma.$transaction.mockImplementation((cb: (tx: unknown) => unknown) => cb(prisma));
    const service = makeService(prisma, undefined, wallets);

    const accepted = await service.accept('booking-1', { providerId: 'provider-1' });

    // No budget, no category fee: the unknown-budget fee (15).
    expect(wallets.charge).toHaveBeenCalledWith(prisma, 'provider-1', 15, 'LEAD_FEE', expect.anything());
    expect(accepted.leadFeeCoins).toBe(15);
    expect(accepted.unlockTokenCost).toBe(15);
  });

  it('accept: insufficient coins is a 402 and nothing after the charge runs (the booking stays pending)', async () => {
    const prisma = makePrismaMock();
    const gateway = makeGatewayMock();
    const wallets = makeWalletsMock();
    wallets.charge.mockRejectedValue(new InsufficientCoinsException(25, 3));
    prisma.booking.findUnique.mockResolvedValue(bookingRow());
    prisma.$transaction.mockImplementation((cb: (tx: unknown) => unknown) => cb(prisma));
    const service = makeService(prisma, gateway, wallets);

    const error = await service.accept('booking-1', { providerId: 'provider-1' }).catch((e: unknown) => e);

    expect(error).toBeInstanceOf(InsufficientCoinsException);
    expect((error as InsufficientCoinsException).getStatus()).toBe(402);
    expect((error as InsufficientCoinsException).getResponse()).toMatchObject({ code: 'INSUFFICIENT_COINS' });
    expect(prisma.booking.update).not.toHaveBeenCalled();
    expect(prisma.conversation.create).not.toHaveBeenCalled();
    expect(gateway.emitBookingAccepted).not.toHaveBeenCalled();
  });

  it('accept: losing the race to another accept is a 409 and charges nothing', async () => {
    const prisma = makePrismaMock();
    const wallets = makeWalletsMock();
    prisma.booking.findUnique.mockResolvedValue(bookingRow());
    prisma.booking.updateMany.mockResolvedValue({ count: 0 });
    prisma.$transaction.mockImplementation((cb: (tx: unknown) => unknown) => cb(prisma));
    const service = makeService(prisma, undefined, wallets);

    await expect(service.accept('booking-1', { providerId: 'provider-1' })).rejects.toBeInstanceOf(
      ConflictException,
    );
    expect(wallets.charge).not.toHaveBeenCalled();
    expect(prisma.conversation.create).not.toHaveBeenCalled();
  });

  it('accept and decline: reject a missing booking, a foreign provider, and a non-pending booking', async () => {
    const prisma = makePrismaMock();
    prisma.booking.findUnique.mockResolvedValue(null);
    const service = makeService(prisma);

    await expect(service.accept('missing', { providerId: 'provider-1' })).rejects.toBeInstanceOf(
      NotFoundException,
    );
    await expect(service.decline('missing', { providerId: 'provider-1' })).rejects.toBeInstanceOf(
      NotFoundException,
    );

    prisma.booking.findUnique.mockResolvedValue(bookingRow());
    await expect(
      service.accept('booking-1', { providerId: 'provider-2' }),
    ).rejects.toBeInstanceOf(ForbiddenException);
    await expect(
      service.decline('booking-1', { providerId: 'provider-2' }),
    ).rejects.toBeInstanceOf(ForbiddenException);

    prisma.booking.findUnique.mockResolvedValue(bookingRow({ status: 'ACCEPTED' }));
    await expect(
      service.accept('booking-1', { providerId: 'provider-1' }),
    ).rejects.toBeInstanceOf(ConflictException);
    await expect(
      service.decline('booking-1', { providerId: 'provider-1' }),
    ).rejects.toBeInstanceOf(ConflictException);
  });

  it('decline: declines without spending a token and keeps phones masked', async () => {
    const prisma = makePrismaMock();
    const gateway = makeGatewayMock();
    prisma.booking.findUnique.mockResolvedValue(bookingRow());
    prisma.booking.update.mockResolvedValue(bookingRow({ status: 'DECLINED' }));
    const service = makeService(prisma, gateway);

    const declined = await service.decline('booking-1', { providerId: 'provider-1' });

    expect(declined.status).toBe('DECLINED');
    expect(declined.contactUnlocked).toBe(false);
    expect(declined.seeker?.phone).toBe(MASKED_PHONE);
    expect(declined.service?.providerPhone).toBe(MASKED_PHONE);
    expect(prisma.booking.updateMany).not.toHaveBeenCalled();
    expect(prisma.conversation.create).not.toHaveBeenCalled();
    expect(gateway.emitBookingDeclined).toHaveBeenCalledWith(
      'seeker-1',
      'provider-user-1',
      declined,
    );
  });

  it('findAll: masks phones on locked bookings', async () => {
    const prisma = makePrismaMock();
    prisma.booking.findMany.mockResolvedValue([bookingRow()]);
    const service = makeService(prisma);

    const rows = await service.findAll({ providerId: 'provider-1', ...page });

    expect(rows).toHaveLength(1);
    expect(rows[0].seeker?.phone).toBe(MASKED_PHONE);
    expect(rows[0].service?.providerPhone).toBe(MASKED_PHONE);
  });

  it('create: accepts a secondary category the provider registered, and stores it on the booking', async () => {
    const prisma = makePrismaMock();
    prisma.user.findUnique.mockResolvedValue(seekerUser());
    prisma.service.findUnique.mockResolvedValue({
      id: 'service-1',
      providerId: 'provider-1',
      status: 'ACTIVE',
    });
    prisma.providerService.findMany.mockResolvedValue([
      { categoryId: 'cat-electrician' },
      { categoryId: 'cat-plumber' },
    ]);
    prisma.booking.create.mockImplementation(async ({ data }: { data: Record<string, unknown> }) =>
      bookingRow({ ...data, categoryId: data.categoryId ?? null }),
    );
    const service = makeService(prisma);

    const created = await service.create({
      seekerId: 'seeker-1',
      serviceId: 'service-1',
      categoryId: 'cat-plumber',
      address: 'Depalpur',
      lat: 30.66,
      lng: 73.65,
      locationName: 'Depalpur',
      neededAt: new Date(),
    });

    expect(created.categoryId).toBe('cat-plumber');
    expect(prisma.booking.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ categoryId: 'cat-plumber' }),
      }),
    );
  });

  it('create: rejects a category the provider has not registered, writing nothing', async () => {
    const prisma = makePrismaMock();
    prisma.user.findUnique.mockResolvedValue(seekerUser());
    prisma.service.findUnique.mockResolvedValue({
      id: 'service-1',
      providerId: 'provider-1',
      status: 'ACTIVE',
    });
    prisma.providerService.findMany.mockResolvedValue([{ categoryId: 'cat-electrician' }]);
    const service = makeService(prisma);

    await expect(
      service.create({
        seekerId: 'seeker-1',
        serviceId: 'service-1',
        categoryId: 'cat-plumber',
        address: 'Depalpur',
        lat: 30.66,
        lng: 73.65,
        locationName: 'Depalpur',
        neededAt: new Date(),
      }),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(prisma.booking.create).not.toHaveBeenCalled();
  });

  it('create: without a categoryId, no assignment check runs and no category is stored', async () => {
    const prisma = makePrismaMock();
    prisma.user.findUnique.mockResolvedValue(seekerUser());
    prisma.service.findUnique.mockResolvedValue({ id: 'service-1', status: 'ACTIVE' });
    prisma.booking.create.mockImplementation(async ({ data }: { data: Record<string, unknown> }) =>
      bookingRow({ ...data, categoryId: null }),
    );
    const service = makeService(prisma);

    const created = await service.create({
      seekerId: 'seeker-1',
      serviceId: 'service-1',
      address: 'Depalpur',
      lat: 30.66,
      lng: 73.65,
      locationName: 'Depalpur',
      neededAt: new Date(),
    });

    expect(created.categoryId).toBeNull();
    expect(prisma.providerService.findMany).not.toHaveBeenCalled();
    const data = prisma.booking.create.mock.calls[0][0].data as Record<string, unknown>;
    expect('categoryId' in data).toBe(false);
  });

  it('findAll: unlockTokenCost is the lead fee once accepted, 0 otherwise', async () => {
    const prisma = makePrismaMock();
    const acceptedAt = new Date('2026-12-13T00:00:00.000Z');
    prisma.booking.findMany.mockResolvedValue([
      bookingRow({ status: 'ACCEPTED', contactUnlocked: true, leadFeeCoins: 40, createdAt: acceptedAt }),
      bookingRow({ id: 'booking-2', status: 'PENDING', contactUnlocked: false, leadFeeCoins: 25 }),
    ]);
    const service = makeService(prisma);

    const rows = await service.findAll({ seekerId: 'seeker-1', ...page });

    expect(rows[0].unlockTokenCost).toBe(40);
    expect(rows[0].leadFeeCoins).toBe(40);
    expect(rows[0].createdAt).toEqual(acceptedAt);
    expect(rows[1].unlockTokenCost).toBe(0);
    expect(rows[1].leadFeeCoins).toBe(25);
  });

  it('findAll: requires a seeker/provider identity or admin, and pages with limit/offset', async () => {
    const prisma = makePrismaMock();
    prisma.booking.findMany.mockResolvedValue([]);
    const service = makeService(prisma);

    await expect(service.findAll({ ...page })).rejects.toBeInstanceOf(ForbiddenException);
    expect(prisma.booking.findMany).not.toHaveBeenCalled();

    await service.findAll({ asAdmin: true, limit: 20, offset: 40 });
    expect(prisma.booking.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ take: 20, skip: 40 }),
    );
    await service.findAll({ providerId: 'provider-1', ...page });
    expect(prisma.booking.findMany).toHaveBeenLastCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ service: { providerId: 'provider-1' } }),
      }),
    );
  });

  it('update: only the owning seeker (or an admin) can edit a pending request; status never changes and the note is masked', async () => {
    const prisma = makePrismaMock();
    prisma.booking.findUnique.mockResolvedValue(bookingRow());
    prisma.booking.update.mockImplementation(async ({ data }: { data: Record<string, unknown> }) =>
      bookingRow({ ...data }),
    );
    const service = makeService(prisma);

    await expect(
      service.update('booking-1', { address: 'Okara' }, actor({ id: 'seeker-2' })),
    ).rejects.toBeInstanceOf(NotFoundException);
    expect(prisma.booking.update).not.toHaveBeenCalled();

    await service.update(
      'booking-1',
      { note: 'ring 03001234567', status: 'ACCEPTED' } as never,
      actor(),
    );
    const data = prisma.booking.update.mock.calls[0][0].data as Record<string, unknown>;
    expect('status' in data).toBe(false);
    expect(data.note).not.toContain('03001234567');

    await service.update('booking-1', { address: 'Okara' }, actor({ id: 'admin-1', role: 'admin' }));
    expect(prisma.booking.update).toHaveBeenCalledTimes(2);

    prisma.booking.findUnique.mockResolvedValue(bookingRow({ status: 'ACCEPTED' }));
    await expect(service.update('booking-1', { address: 'Okara' }, actor())).rejects.toBeInstanceOf(
      ConflictException,
    );
  });

  it('cancel and complete: seeker-owned transitions guarded by the current status', async () => {
    const prisma = makePrismaMock();
    prisma.booking.findUnique.mockResolvedValue(bookingRow());
    prisma.booking.findUniqueOrThrow.mockResolvedValue(bookingRow({ status: 'CANCELLED' }));
    const service = makeService(prisma);

    await expect(service.cancel('booking-1', actor({ id: 'seeker-2' }))).rejects.toBeInstanceOf(
      NotFoundException,
    );
    await expect(
      service.complete('booking-1', actor({ id: 'provider-user-1', role: 'provider', providerId: 'provider-1' })),
    ).rejects.toBeInstanceOf(NotFoundException);
    expect(prisma.booking.updateMany).not.toHaveBeenCalled();

    const cancelled = await service.cancel('booking-1', actor());
    expect(cancelled.status).toBe('CANCELLED');
    expect(prisma.booking.updateMany).toHaveBeenCalledWith({
      where: { id: 'booking-1', status: { in: ['PENDING', 'ACCEPTED'] } },
      data: { status: 'CANCELLED' },
    });

    // complete only from ACCEPTED: the conditional update matches nothing.
    prisma.booking.updateMany.mockResolvedValue({ count: 0 });
    await expect(service.complete('booking-1', actor())).rejects.toBeInstanceOf(ConflictException);
    expect(prisma.booking.updateMany).toHaveBeenLastCalledWith({
      where: { id: 'booking-1', status: { in: ['ACCEPTED'] } },
      data: { status: 'COMPLETED' },
    });
  });

  it('createBookingSchema: rejects a past neededAt and over-long address/note, with field messages', () => {
    // Real UUIDs: the schema validates id formats, unlike the
    // service-level tests above, which bypass the Zod pipe.
    // neededAt arrives as an ISO string from the form, as here.
    const valid = {
      seekerId: '11111111-1111-4111-8111-111111111111',
      serviceId: '22222222-2222-4222-8222-222222222222',
      address: 'Depalpur',
      lat: 30.66,
      lng: 73.65,
      locationName: 'Depalpur',
      neededAt: new Date(Date.now() + 3600_000).toISOString(),
    };
    expect(createBookingSchema.safeParse(valid).success).toBe(true);
    expect(
      createBookingSchema.safeParse({
        ...valid,
        categoryId: '33333333-3333-4333-8333-333333333333',
      }).success,
    ).toBe(true);
    expect(createBookingSchema.safeParse({ ...valid, categoryId: 'not-a-uuid' }).success).toBe(
      false,
    );
    expect(
      createBookingSchema.safeParse({ ...valid, address: 'x'.repeat(200) }).success,
    ).toBe(true);
    expect(
      createBookingSchema.safeParse({ ...valid, note: 'x'.repeat(500) }).success,
    ).toBe(true);
    expect(createBookingSchema.safeParse({ ...valid, address: '   ' }).success).toBe(false);
    expect(
      createBookingSchema.safeParse({ ...valid, seekerId: 'not-a-uuid' }).success,
    ).toBe(false);

    const past = createBookingSchema.safeParse({
      ...valid,
      neededAt: new Date(Date.now() - 3600_000).toISOString(),
    });
    expect(past.success).toBe(false);
    if (!past.success) {
      expect(past.error.issues.map((issue) => issue.message)).toContain(
        'neededAt must be in the future.',
      );
    }

    const longAddress = createBookingSchema.safeParse({ ...valid, address: 'x'.repeat(201) });
    expect(longAddress.success).toBe(false);
    if (!longAddress.success) {
      expect(longAddress.error.issues.map((issue) => issue.message)).toContain(
        'Address must be at most 200 characters.',
      );
    }

    const longNote = createBookingSchema.safeParse({ ...valid, note: 'x'.repeat(501) });
    expect(longNote.success).toBe(false);
    if (!longNote.success) {
      expect(longNote.error.issues.map((issue) => issue.message)).toContain(
        'Note must be at most 500 characters.',
      );
    }
  });

  it('accept: writes contactExpiresAt from the configured visibility, keeps the stored unlock flag, and shows phones while unexpired', async () => {
    const prisma = makePrismaMock();
    const gateway = makeGatewayMock();
    const before = Date.now();
    prisma.platformSettings.findUnique.mockResolvedValue({
      suspensionDurationDays: 7,
      contactVisibilityDays: 10,
      updatedAt: new Date(),
      updatedBy: 'admin-1',
    });
    prisma.booking.findUnique.mockResolvedValue(bookingRow());
    prisma.booking.update.mockImplementation(async ({ data }: { data: Record<string, unknown> }) =>
      bookingRow({ status: 'ACCEPTED', ...data }),
    );
    prisma.conversation.create.mockResolvedValue({ id: 'conversation-1' });
    prisma.$transaction.mockImplementation((cb: (tx: unknown) => unknown) => cb(prisma));
    const service = makeService(prisma, gateway);

    const accepted = await service.accept('booking-1', { providerId: 'provider-1' });

    const updateArg = prisma.booking.update.mock.calls[0][0] as {
      data: { contactUnlocked: boolean; contactExpiresAt: Date };
    };
    expect(updateArg.data.contactUnlocked).toBe(true);
    const expiresAt = updateArg.data.contactExpiresAt.getTime();
    expect(expiresAt - before).toBeGreaterThanOrEqual(10 * 24 * 60 * 60 * 1000 - 5000);
    expect(expiresAt - before).toBeLessThanOrEqual(10 * 24 * 60 * 60 * 1000 + 5000);
    expect(accepted.contactUnlocked).toBe(true);
    expect(accepted.contactExpiresAt).toEqual(updateArg.data.contactExpiresAt);
    expect(accepted.seeker?.phone).toBe('0300-1111111');
    expect(accepted.service?.providerPhone).toBe('0300-2222222');
  });

  it('booking entity: phones mask after expiry, stay visible when grandfathered (NULL expiry), and keep the stored flag', () => {
    const past = new Date(Date.now() - 1000);
    const future = new Date(Date.now() + 60_000);

    const expired = toBookingEntity(
      bookingRow({ contactUnlocked: true, contactExpiresAt: past }),
      { seekerId: 'seeker-1' },
    );
    expect(expired.contactUnlocked).toBe(true);
    expect(expired.contactExpiresAt).toEqual(past);
    expect(expired.seeker?.phone).toBe(MASKED_PHONE);
    expect(expired.service?.providerPhone).toBe(MASKED_PHONE);
    expect(isBookingContactVisible({ contactUnlocked: true, contactExpiresAt: past })).toBe(false);

    const active = toBookingEntity(
      bookingRow({ contactUnlocked: true, contactExpiresAt: future }),
      { providerId: 'provider-1' },
    );
    expect(active.seeker?.phone).toBe('0300-1111111');
    expect(isBookingContactVisible({ contactUnlocked: true, contactExpiresAt: future })).toBe(true);

    // NULL expiry = grandfathered: visible forever, whatever the
    // current settings say — the row is never rewritten.
    const grandfathered = toBookingEntity(
      bookingRow({ contactUnlocked: true, contactExpiresAt: null }),
      { seekerId: 'seeker-1' },
    );
    expect(grandfathered.seeker?.phone).toBe('0300-1111111');
    expect(isBookingContactVisible({ contactUnlocked: true, contactExpiresAt: null })).toBe(true);

    const locked = toBookingEntity(
      bookingRow({ contactUnlocked: false, contactExpiresAt: null }),
      { seekerId: 'seeker-1' },
    );
    expect(locked.seeker?.phone).toBe(MASKED_PHONE);
  });

  it('create: the service row own category qualifies with no assignments (legacy provider)', async () => {
    const prisma = makePrismaMock();
    prisma.user.findUnique.mockResolvedValue(seekerUser());
    prisma.service.findUnique.mockResolvedValue({
      id: 'service-1',
      providerId: 'provider-1',
      categoryId: 'cat-electrician',
      status: 'ACTIVE',
      provider: { user: { status: 'ACTIVE' } },
    });
    prisma.providerService.findMany.mockResolvedValue([]);
    prisma.booking.create.mockImplementation(async ({ data }: { data: Record<string, unknown> }) =>
      bookingRow({ ...data, categoryId: data.categoryId ?? null }),
    );
    const service = makeService(prisma);

    const created = await service.create({
      seekerId: 'seeker-1',
      serviceId: 'service-1',
      categoryId: 'cat-electrician',
      address: 'Depalpur',
      lat: 30.66,
      lng: 73.65,
      locationName: 'Depalpur',
      neededAt: new Date(),
    });

    expect(created.categoryId).toBe('cat-electrician');
    expect(prisma.booking.create).toHaveBeenCalled();
  });

  it('create: an unavailable (manually suspended) provider cannot be booked directly', async () => {
    const prisma = makePrismaMock();
    prisma.user.findUnique.mockResolvedValue(seekerUser());
    prisma.service.findUnique.mockResolvedValue({
      id: 'service-1',
      providerId: 'provider-1',
      categoryId: 'cat-electrician',
      status: 'ACTIVE',
      provider: { user: { status: 'SUSPENDED' } },
    });
    const service = makeService(prisma);

    await expect(
      service.create({
        seekerId: 'seeker-1',
        serviceId: 'service-1',
        address: 'Depalpur',
        lat: 30.66,
        lng: 73.65,
        locationName: 'Depalpur',
        neededAt: new Date(),
      }),
    ).rejects.toThrow('not currently available');
    expect(prisma.booking.create).not.toHaveBeenCalled();
  });

  it('create: missing or 0,0 coordinates are a 400; given coordinates + locationName store as sent', async () => {
    const prisma = makePrismaMock();
    prisma.user.findUnique.mockResolvedValue(seekerUser());
    prisma.service.findUnique.mockResolvedValue({ id: 'service-1', status: 'ACTIVE' });
    prisma.booking.create.mockImplementation(async ({ data }: { data: Record<string, unknown> }) =>
      bookingRow({ ...data, categoryId: null }),
    );
    const service = makeService(prisma);
    const base = {
      seekerId: 'seeker-1',
      serviceId: 'service-1',
      address: 'Depalpur',
      neededAt: new Date(),
    };

    await expect(
      service.create(base as never),
    ).rejects.toBeInstanceOf(BadRequestException);
    await expect(
      service.create({ ...base, lat: 0, lng: 0 }),
    ).rejects.toBeInstanceOf(BadRequestException);
    await expect(
      service.create({ ...base, lat: 999, lng: 73.65 }),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(prisma.booking.create).not.toHaveBeenCalled();

    const withLocation = await service.create({
      ...base,
      lat: 30.66,
      lng: 73.65,
      locationName: 'Depalpur',
    });
    expect(withLocation.lat).toBe(30.66);
    expect(withLocation.lng).toBe(73.65);
    expect(withLocation.locationName).toBe('Depalpur');
  });

  it('findAll: zero bookings is a successful empty list, not an error', async () => {
    const prisma = makePrismaMock();
    prisma.booking.findMany.mockResolvedValue([]);
    const service = makeService(prisma);

    await expect(service.findAll({ providerId: 'provider-1', ...page })).resolves.toEqual([]);
    await expect(service.findAll({ seekerId: 'seeker-1', ...page })).resolves.toEqual([]);
  });

  it('booking entity: exposes booking, service and provider coordinates for distance/map', () => {
    const entity = toBookingEntity(
      bookingRow({
        service: {
          id: 'service-1',
          providerId: 'provider-1',
          title: 'Fan work',
          description: '',
          priceAmount: 1500,
          visitCharges: 200,
          categoryId: 'cat-1',
          lat: 30.7,
          lng: 73.7,
          locationName: 'Depalpur',
          provider: {
            id: 'provider-1',
            userId: 'provider-user-1',
            lat: 30.71,
            lng: 73.71,
            locationName: 'Depalpur',
            user: { id: 'provider-user-1', name: 'Rafiq Ahmed', phone: '0300-2222222' },
          },
        },
      }) as never,
    );
    expect(entity.lat).toBe(30.66);
    expect(entity.lng).toBe(73.65);
    expect(entity.service?.lat).toBe(30.7);
    expect(entity.service?.providerLat).toBe(30.71);
    expect(entity.service?.providerLng).toBe(73.71);
    expect(entity.locationName).toBe('Depalpur');
    expect(entity.service?.locationName).toBe('Depalpur');
    expect(entity.service?.providerLocationName).toBe('Depalpur');
  });

  it('createBookingSchema: impossible and malformed neededAt are rejected, never shifted', () => {
    const valid = {
      seekerId: '11111111-1111-4111-8111-111111111111',
      serviceId: '22222222-2222-4222-8222-222222222222',
      address: 'Depalpur',
      lat: 30.66,
      lng: 73.65,
      locationName: 'Depalpur',
    };
    for (const neededAt of [
      '2026-11-31T10:00:00.000Z',
      '11/31/2026',
      'garbage',
      null,
      0,
    ]) {
      const result = createBookingSchema.safeParse({ ...valid, neededAt });
      expect(result.success, String(neededAt)).toBe(false);
    }
    const impossible = createBookingSchema.safeParse({
      ...valid,
      neededAt: '2999-11-31T10:00:00.000Z',
    });
    if (!impossible.success) {
      expect(impossible.error.issues.map((issue) => issue.message)).toContain(
        'neededAt must be a valid date and time.',
      );
    }
    // Out-of-range coordinates are a validation error, not stored.
    const future = new Date(Date.now() + 3600_000).toISOString();
    expect(
      createBookingSchema.safeParse({ ...valid, neededAt: future, lat: 999 }).success,
    ).toBe(false);
    expect(
      createBookingSchema.safeParse({ ...valid, neededAt: future, lng: -999 }).success,
    ).toBe(false);
    // Missing, half, or 0,0 coordinates are rejected: a real
    // location is required on every booking.
    const { lat: _lat, lng: _lng, ...noCoords } = valid;
    expect(createBookingSchema.safeParse({ ...noCoords, neededAt: future }).success).toBe(false);
    expect(
      createBookingSchema.safeParse({ ...noCoords, lat: 30.66, neededAt: future }).success,
    ).toBe(false);
    expect(
      createBookingSchema.safeParse({ ...valid, lat: 0, lng: 0, neededAt: future }).success,
    ).toBe(false);
    expect(createBookingSchema.safeParse({ ...valid, neededAt: future }).success).toBe(true);
  });

});
