import { BadRequestException } from '@nestjs/common';
import { JobsService } from './modules/jobs/jobs.service.js';
import { ProviderServicesService } from './modules/provider-services/provider-services.service.js';
import { updateUserSchema } from './modules/users/dto/update-user.dto.js';
import type { PrismaService } from './prisma/prisma.service.js';

// location_name flow, signup without an area, and real-coords
// validation at the service/DTO layer (mocked Prisma, no DB).
const SEEKER_PHONE = '0300-1111111';

describe('location_name flow and signup without an area', () => {
  it('createProfileRows syncs an ACTIVE bookable service with locationName, no area needed', async () => {
    const serviceCreate = vi.fn().mockResolvedValue({ id: 'svc-1' });
    const tx = {
      provider: {
        findUnique: vi.fn().mockResolvedValue({
          id: 'provider-1',
          about: 'Fan wiring',
          photos: [],
          profilePic: '',
          address: 'Depalpur',
          lat: 30.66,
          lng: 73.65,
          locationName: 'Depalpur',
          visitCharges: 200,
          priceMin: 1000,
          priceMax: 3000,
          availability: { days: ['Mon'], hours: '9-5' },
        }),
      },
      serviceCategory: {
        findMany: vi
          .fn()
          .mockResolvedValue([{ id: 'cat-1', name: 'Electrician' }]),
        findUnique: vi
          .fn()
          .mockResolvedValue({ id: 'cat-1', name: 'Electrician' }),
      },
      serviceSubcategory: {
        findMany: vi
          .fn()
          .mockResolvedValue([
            { id: 'sub-1', mainCategoryId: 'cat-1', name: 'Fan' },
          ]),
      },
      providerService: {
        create: vi
          .fn()
          .mockImplementation(async ({ data }: { data: object }) => ({
            id: 'row-1',
            ...data,
          })),
      },
      service: {
        findFirst: vi.fn().mockResolvedValue(null),
        create: serviceCreate,
      },
      platformSettings: { findUnique: vi.fn().mockResolvedValue(null) },
    };
    const service = new ProviderServicesService(tx as unknown as PrismaService);
    await service.createProfileRows(tx as never, 'provider-1', [
      {
        categoryId: 'cat-1',
        subcategoryIds: ['sub-1'],
        isPrimary: true,
        experience: 5,
      },
    ]);
    expect(serviceCreate).toHaveBeenCalledOnce();
    const data = serviceCreate.mock.calls[0][0].data as Record<string, unknown>;
    expect(data.status).toBe('ACTIVE');
    expect(data.locationName).toBe('Depalpur');
    expect(data.lat).toBe(30.66);
    expect(data).not.toHaveProperty('serviceAreaId');
    expect(data).not.toHaveProperty('priceUnit');
  });
  it('job create stores locationName and rejects missing/0,0 coordinates with a 400', async () => {
    const prisma = {
      user: {
        findUnique: vi.fn().mockResolvedValue({
          id: 'seeker-1',
          suspendedUntil: null,
          lastStrikeResetAt: null,
          role: { id: 'role-seeker', role: 'seeker', status: 'ACTIVE' },
        }),
        update: vi.fn(),
      },
      serviceCategory: {
        findUnique: vi
          .fn()
          .mockResolvedValue({ id: 'cat-1', isActive: true, leadFeeCoins: 0 }),
      },
      job: {
        create: vi
          .fn()
          .mockImplementation(async ({ data }: { data: object }) => ({
            id: 'job-1',
            status: 'PENDING',
            description: '',
            address: '',
            requestedAt: new Date(),
            createdAt: new Date(),
            updatedAt: new Date(),
            seeker: { id: 'seeker-1', name: 'Ayesha', phone: SEEKER_PHONE },
            category: { id: 'cat-1', slug: 'electrician', name: 'Electrician' },
            ...data,
          })),
      },
      userReport: { count: vi.fn().mockResolvedValue(0) },
      platformSettings: { findUnique: vi.fn().mockResolvedValue(null) },
    };
    const service = new JobsService(prisma as unknown as PrismaService);
    const base = {
      seekerId: 'seeker-1',
      categoryId: 'cat-1',
      title: 'Fix fan',
    };
    await expect(service.create(base as never)).rejects.toBeInstanceOf(
      BadRequestException,
    );
    await expect(
      service.create({ ...base, latitude: 0, longitude: 0 }),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(prisma.job.create).not.toHaveBeenCalled();
    const created = await service.create({
      ...base,
      latitude: 30.66,
      longitude: 73.65,
      locationName: 'Depalpur',
    });
    expect(created.locationName).toBe('Depalpur');
    expect(created.seeker.phone).toBe('masked');
  });
  it('provider profile update DTO: real pair or nothing, removed fields stripped', () => {
    expect(
      updateUserSchema.safeParse({ providerListing: { about: 'Hi' } }).success,
    ).toBe(true);
    expect(
      updateUserSchema.safeParse({ providerListing: { lat: 30.66 } }).success,
    ).toBe(false);
    expect(
      updateUserSchema.safeParse({ providerListing: { lat: 0, lng: 0 } })
        .success,
    ).toBe(false);
    const parsed = updateUserSchema.parse({
      providerListing: {
        lat: 30.66,
        lng: 73.65,
        locationName: 'Depalpur',
        serviceAreaId: 'dddddddd-dddd-4ddd-8ddd-dddddddddddd',
        priceUnit: 'FIXED',
      },
    });
    expect(parsed.providerListing?.locationName).toBe('Depalpur');
    expect(parsed.providerListing).not.toHaveProperty('serviceAreaId');
    expect(parsed.providerListing).not.toHaveProperty('priceUnit');
  });
});
