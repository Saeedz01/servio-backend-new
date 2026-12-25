import { BookingsService } from './modules/bookings/bookings.service.js';
import { ServicesService } from './modules/services/services.service.js';
import { UsersService } from './modules/users/users.service.js';
import type { PrismaService } from './prisma/prisma.service.js';
// Contact masking + location_name + real-coords rules, end to end
// at the service layer with mocked Prisma (no database touched).
// Owner rule: BOTH numbers stay hidden until a token is spent;
// the only unmask surfaces are a party reading an unlocked
// booking and the job reveal endpoint (covered in jobs specs).
const SEEKER_PHONE = '0300-1111111';
const PROVIDER_PHONE = '0300-2222222';
function userRow() {
  return {
    id: 'user-1',
    name: 'Rafiq Ahmed',
    phone: PROVIDER_PHONE,
    password: 'hash',
    roleId: 'role-provider',
    status: 'ACTIVE',
    suspendedUntil: null,
    lastStrikeResetAt: null,
    createdAt: new Date(),
    updatedAt: new Date(),
    role: { id: 'role-provider', role: 'provider', status: 'ACTIVE' },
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
  };
}
function unlockedBookingRow() {
  return {
    id: 'booking-1',
    seekerId: 'seeker-1',
    serviceId: 'service-1',
    categoryId: null,
    address: 'Depalpur',
    lat: 30.66,
    lng: 73.65,
    locationName: 'Depalpur',
    note: '',
    neededAt: new Date(),
    status: 'ACCEPTED',
    contactUnlocked: true,
    contactExpiresAt: null,
    leadFeeCoins: 25,
    budgetMax: null,
    createdAt: new Date(),
    updatedAt: new Date(),
    seeker: { id: 'seeker-1', name: 'Ayesha', phone: SEEKER_PHONE },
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
        lat: 30.66,
        lng: 73.65,
        locationName: 'Depalpur',
        user: {
          id: 'provider-user-1',
          name: 'Rafiq Ahmed',
          phone: PROVIDER_PHONE,
        },
      },
    },
  };
}
describe('contact masking', () => {
  it('GET /users list and detail always mask the phone, and expose locationName', async () => {
    const prisma = {
      user: {
        findMany: vi.fn().mockResolvedValue([userRow()]),
        findUnique: vi.fn().mockResolvedValue(userRow()),
      },
      userReport: { count: vi.fn().mockResolvedValue(0) },
      platformSettings: { findUnique: vi.fn().mockResolvedValue(null) },
    };
    const service = new UsersService(prisma as unknown as PrismaService);
    const list = await service.findAll();
    expect(list[0].phone).toBe('masked');
    expect(list[0].providerListing?.locationName).toBe('Depalpur');
    expect(list[0].providerListing).not.toHaveProperty('serviceAreaId');
    expect(list[0].providerListing).not.toHaveProperty('priceUnit');
    const detail = await service.findOne('user-1');
    expect(detail.phone).toBe('masked');
    expect(detail.phone).not.toBe(PROVIDER_PHONE);
  });
  it('booking list/detail: unlocked phones unmask only for a party identity', async () => {
    const prisma = {
      booking: {
        findMany: vi.fn().mockResolvedValue([unlockedBookingRow()]),
        findUnique: vi.fn().mockResolvedValue(unlockedBookingRow()),
      },
      userReport: { count: vi.fn().mockResolvedValue(0) },
      platformSettings: { findUnique: vi.fn().mockResolvedValue(null) },
    };
    const service = new BookingsService(prisma as unknown as PrismaService);
    const page = { limit: 100, offset: 0 };
    // A list needs a caller identity (or the admin flag).
    await expect(service.findAll({ ...page })).rejects.toThrow('Missing caller identity');
    // Admin listing and a non-party identity: masked, even though
    // the booking is unlocked and unexpired.
    for (const rows of [
      await service.findAll({ asAdmin: true, ...page }),
      await service.findAll({ seekerId: 'someone-else', ...page }),
      await service.findAll({ providerId: 'someone-else', ...page }),
    ]) {
      expect(rows[0].seeker?.phone).toBe('masked');
      expect(rows[0].service?.providerPhone).toBe('masked');
      expect(rows[0].locationName).toBe('Depalpur');
    }
    const anonymous = await service.findOne('booking-1');
    expect(anonymous.seeker?.phone).toBe('masked');
    const stranger = await service.findOne('booking-1', {
      seekerId: 'someone-else',
    });
    expect(stranger.service?.providerPhone).toBe('masked');
    // Either party identity unmasks both numbers.
    const asSeeker = await service.findOne('booking-1', {
      seekerId: 'seeker-1',
    });
    expect(asSeeker.seeker?.phone).toBe(SEEKER_PHONE);
    expect(asSeeker.service?.providerPhone).toBe(PROVIDER_PHONE);
    const asProvider = await service.findAll({ providerId: 'provider-1', ...page });
    expect(asProvider[0].seeker?.phone).toBe(SEEKER_PHONE);
    expect(asProvider[0].service?.providerPhone).toBe(PROVIDER_PHONE);
  });
  it('GET /services list and detail always mask the provider phone', async () => {
    const row = {
      id: 'service-1',
      providerId: 'provider-1',
      title: 'Fan work',
      description: '',
      imageUrl: '',
      address: 'Depalpur',
      lat: 30.66,
      lng: 73.65,
      locationName: 'Depalpur',
      radiusKm: 10,
      priceAmount: 1500,
      availability: {},
      status: 'ACTIVE',
      categoryId: 'cat-1',
      providerServiceId: null,
      specialty: [],
      experience: 5,
      visitCharges: 200,
      createdAt: new Date(),
      updatedAt: new Date(),
      provider: {
        id: 'provider-1',
        userId: 'user-1',
        profilePic: null,
        lat: 30.66,
        lng: 73.65,
        locationName: 'Depalpur',
        user: {
          id: 'user-1',
          name: 'Rafiq Ahmed',
          phone: PROVIDER_PHONE,
          status: 'ACTIVE',
        },
      },
    };
    const prisma = {
      service: {
        findMany: vi.fn().mockResolvedValue([row]),
        findUnique: vi.fn().mockResolvedValue(row),
      },
      providerService: { findMany: vi.fn().mockResolvedValue([]) },
    };
    const service = new ServicesService(prisma as unknown as PrismaService);
    const list = await service.findAll({ status: 'ACTIVE' });
    expect(list[0].provider?.phone).toBe('masked');
    expect(list[0].locationName).toBe('Depalpur');
    expect(list[0].provider?.locationName).toBe('Depalpur');
    expect(list[0]).not.toHaveProperty('serviceAreaId');
    expect(list[0]).not.toHaveProperty('priceUnit');
    const detail = await service.findOne('service-1');
    expect(detail.provider?.phone).toBe('masked');
    expect(detail.provider?.phone).not.toBe(PROVIDER_PHONE);
  });
});
