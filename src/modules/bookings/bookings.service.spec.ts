import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  NotFoundException,
} from '@nestjs/common';
import { BookingsService } from './bookings.service.js';
import type { PrismaService } from '../../prisma/prisma.service.js';
import type { ServioGateway } from '../../realtime/servio.gateway.js';
import { createBookingSchema } from './dto/create-booking.dto.js';
import { MASKED_PHONE } from './entities/booking.entity.js';

// A fake PrismaService: every database method is a vi.fn() the test
// controls. No real database is touched.
function makePrismaMock() {
  return {
    user: { findUnique: vi.fn(), update: vi.fn() },
    service: { findUnique: vi.fn() },
    booking: { create: vi.fn(), findMany: vi.fn(), findUnique: vi.fn(), update: vi.fn() },
    providerTokenWallet: { updateMany: vi.fn() },
    conversation: { create: vi.fn() },
    $transaction: vi.fn(),
  };
}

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
    address: 'Depalpur',
    lat: 30.66,
    lng: 73.65,
    note: 'Fan repair',
    neededAt: new Date(),
    status: 'PENDING',
    contactUnlocked: false,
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
    const service = new BookingsService(
      prisma as unknown as PrismaService,
      gateway as unknown as ServioGateway,
    );

    const created = await service.create({
      seekerId: 'seeker-1',
      serviceId: 'service-1',
      address: 'Depalpur',
      neededAt: new Date(),
    });

    expect(created.status).toBe('PENDING');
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
    const service = new BookingsService(
      prisma as unknown as PrismaService,
      gateway as unknown as ServioGateway,
    );
    const dto = {
      seekerId: 'seeker-1',
      serviceId: 'service-1',
      address: 'Depalpur',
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
    const service = new BookingsService(
      prisma as unknown as PrismaService,
      gateway as unknown as ServioGateway,
    );
    const dto = {
      seekerId: 'seeker-1',
      serviceId: 'service-1',
      address: 'Depalpur',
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

  it('accept: spends 1 token atomically, unlocks, and creates the conversation', async () => {
    const prisma = makePrismaMock();
    const gateway = makeGatewayMock();
    prisma.booking.findUnique.mockResolvedValue(bookingRow());
    prisma.providerTokenWallet.updateMany.mockResolvedValue({ count: 1 });
    prisma.booking.update.mockResolvedValue(bookingRow({ status: 'ACCEPTED', contactUnlocked: true }));
    prisma.conversation.create.mockResolvedValue({ id: 'conversation-1' });
    prisma.$transaction.mockImplementation((cb: (tx: unknown) => unknown) => cb(prisma));
    const service = new BookingsService(
      prisma as unknown as PrismaService,
      gateway as unknown as ServioGateway,
    );

    const accepted = await service.accept('booking-1', { providerId: 'provider-1' });

    expect(prisma.providerTokenWallet.updateMany).toHaveBeenCalledWith({
      where: { providerId: 'provider-1', balance: { gte: 1 } },
      data: { balance: { decrement: 1 } },
    });
    expect(prisma.conversation.create).toHaveBeenCalledWith({
      data: { bookingId: 'booking-1', seekerId: 'seeker-1', providerId: 'provider-1' },
    });
    expect(accepted.status).toBe('ACCEPTED');
    expect(accepted.contactUnlocked).toBe(true);
    expect(accepted.seeker?.phone).toBe('0300-1111111');
    expect(accepted.service?.providerPhone).toBe('0300-2222222');
    expect(gateway.emitBookingAccepted).toHaveBeenCalledWith(
      'seeker-1',
      'provider-user-1',
      accepted,
    );
  });

  it('accept: insufficient coins fails cleanly and the booking stays pending', async () => {
    const prisma = makePrismaMock();
    prisma.booking.findUnique.mockResolvedValue(bookingRow());
    prisma.providerTokenWallet.updateMany.mockResolvedValue({ count: 0 });
    prisma.$transaction.mockImplementation((cb: (tx: unknown) => unknown) => cb(prisma));
    const service = new BookingsService(prisma as unknown as PrismaService);

    await expect(service.accept('booking-1', { providerId: 'provider-1' })).rejects.toBeInstanceOf(
      BadRequestException,
    );
    expect(prisma.booking.update).not.toHaveBeenCalled();
    expect(prisma.conversation.create).not.toHaveBeenCalled();
  });

  it('accept and decline: reject a missing booking, a foreign provider, and a non-pending booking', async () => {
    const prisma = makePrismaMock();
    prisma.booking.findUnique.mockResolvedValue(null);
    const service = new BookingsService(prisma as unknown as PrismaService);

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
    const service = new BookingsService(
      prisma as unknown as PrismaService,
      gateway as unknown as ServioGateway,
    );

    const declined = await service.decline('booking-1', { providerId: 'provider-1' });

    expect(declined.status).toBe('DECLINED');
    expect(declined.contactUnlocked).toBe(false);
    expect(declined.seeker?.phone).toBe(MASKED_PHONE);
    expect(declined.service?.providerPhone).toBe(MASKED_PHONE);
    expect(prisma.providerTokenWallet.updateMany).not.toHaveBeenCalled();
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
    const service = new BookingsService(prisma as unknown as PrismaService);

    const rows = await service.findAll({});

    expect(rows).toHaveLength(1);
    expect(rows[0].seeker?.phone).toBe(MASKED_PHONE);
    expect(rows[0].service?.providerPhone).toBe(MASKED_PHONE);
  });

  it('createBookingSchema: rejects a past neededAt and over-long address/note, with field messages', () => {
    // Real UUIDs: the schema validates id formats, unlike the
    // service-level tests above, which bypass the Zod pipe.
    // neededAt arrives as an ISO string from the form, as here.
    const valid = {
      seekerId: '11111111-1111-4111-8111-111111111111',
      serviceId: '22222222-2222-4222-8222-222222222222',
      address: 'Depalpur',
      neededAt: new Date(Date.now() + 3600_000).toISOString(),
    };
    expect(createBookingSchema.safeParse(valid).success).toBe(true);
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
});
