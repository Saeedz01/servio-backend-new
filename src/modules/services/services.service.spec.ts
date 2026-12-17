import { BadRequestException, ConflictException, NotFoundException } from '@nestjs/common';
import { ServicesService } from './services.service.js';
import { createServiceSchema } from './dto/create-service.dto.js';
import type { PrismaService } from '../../prisma/prisma.service.js';

// A fake PrismaService: every database method is a vi.fn() the test
// controls. No real database is touched.
function makePrismaMock() {
  return {
    provider: { findUnique: vi.fn() },
    serviceCategory: { findUnique: vi.fn(), findMany: vi.fn() },
    providerService: { findUnique: vi.fn(), findMany: vi.fn().mockResolvedValue([]) },
    serviceSubcategory: { findMany: vi.fn().mockResolvedValue([]) },
    service: {
      count: vi.fn(),
      create: vi.fn(),
      findMany: vi.fn(),
      findUnique: vi.fn(),
      update: vi.fn(),
      delete: vi.fn(),
    },
  };
}

function serviceRow(overrides: Record<string, unknown> = {}) {
  return {
    id: 'service-1',
    providerId: 'provider-1',
    title: 'Fan work',
    description: '',
    imageUrl: '',
    address: '',
    lat: 30.66,
    lng: 73.65,
    locationName: 'Depalpur',
    radiusKm: 10,
    priceAmount: 0,
    availability: {},
    status: 'DRAFT',
    categoryId: 'category-1',
    providerServiceId: null,
    specialty: [],
    experience: 0,
    visitCharges: 0,
    createdAt: new Date(),
    updatedAt: new Date(),
    ...overrides,
  };
}

const createDto = {
  providerId: '11111111-1111-4111-8111-111111111111',
  title: 'Fan work',
  categoryId: '22222222-2222-4222-8222-222222222222',
  lat: 30.66,
  lng: 73.65,
  locationName: 'Depalpur',
};

describe('ServicesService', () => {
  it('create: rejects an unknown provider', async () => {
    const prisma = makePrismaMock();
    prisma.provider.findUnique.mockResolvedValue(null);
    const service = new ServicesService(prisma as unknown as PrismaService);

    await expect(service.create(createDto)).rejects.toBeInstanceOf(NotFoundException);
  });

  it('create: rejects a second service for a provider (one service row per provider)', async () => {
    const prisma = makePrismaMock();
    prisma.provider.findUnique.mockResolvedValue({ id: 'provider-1' });
    prisma.serviceCategory.findUnique.mockResolvedValue({ id: 'category-1' });
    prisma.service.count.mockResolvedValue(1);
    const service = new ServicesService(prisma as unknown as PrismaService);

    await expect(service.create(createDto)).rejects.toBeInstanceOf(ConflictException);
  });

  it('create: rejects a new service for a legacy provider who already holds 3 rows', async () => {
    const prisma = makePrismaMock();
    prisma.provider.findUnique.mockResolvedValue({ id: 'provider-1' });
    prisma.serviceCategory.findUnique.mockResolvedValue({ id: 'category-1' });
    prisma.service.count.mockResolvedValue(3);
    const service = new ServicesService(prisma as unknown as PrismaService);

    await expect(service.create(createDto)).rejects.toBeInstanceOf(ConflictException);
  });

  it('create: fills in defaults for availability and status', async () => {
    const prisma = makePrismaMock();
    prisma.provider.findUnique.mockResolvedValue({ id: 'provider-1' });
    prisma.serviceCategory.findUnique.mockResolvedValue({ id: 'category-1' });
    prisma.service.count.mockResolvedValue(0);
    prisma.service.create.mockImplementation(
      async ({ data }: { data: Record<string, unknown> }) => serviceRow({ ...data }),
    );
    const service = new ServicesService(prisma as unknown as PrismaService);

    const created = await service.create(createDto);

    expect(created.availability).toEqual({});
    expect(created.status).toBe('DRAFT');
    expect(created.priceAmount).toBe(0);
    expect(created.providerServiceId).toBeNull();
  });

  it('create: derives the title from the category name when title is absent, empty or blank', async () => {
    const prisma = makePrismaMock();
    prisma.provider.findUnique.mockResolvedValue({ id: 'provider-1' });
    prisma.serviceCategory.findUnique.mockResolvedValue({ id: 'category-1', name: 'Electrician' });
    prisma.service.count.mockResolvedValue(0);
    prisma.service.create.mockImplementation(
      async ({ data }: { data: Record<string, unknown> }) => serviceRow({ ...data }),
    );
    const service = new ServicesService(prisma as unknown as PrismaService);
    const { title: _title, ...withoutTitle } = createDto;

    const derived = await service.create(withoutTitle);
    expect(derived.title).toBe('Electrician');

    const empty = await service.create({ ...withoutTitle, title: '' });
    expect(empty.title).toBe('Electrician');

    const blank = await service.create({ ...withoutTitle, title: '   ' });
    expect(blank.title).toBe('Electrician');

    const given = await service.create({ ...withoutTitle, title: '  Fan work  ' });
    expect(given.title).toBe('Fan work');
  });

  it('create: accepts a matching providerServiceId link, and rejects unknown or mismatched links', async () => {
    const prisma = makePrismaMock();
    prisma.provider.findUnique.mockResolvedValue({ id: 'provider-1' });
    prisma.serviceCategory.findUnique.mockResolvedValue({ id: 'category-1' });
    prisma.service.count.mockResolvedValue(0);
    prisma.service.create.mockImplementation(
      async ({ data }: { data: Record<string, unknown> }) => serviceRow({ ...data }),
    );
    const service = new ServicesService(prisma as unknown as PrismaService);
    const linkDto = {
      ...createDto,
      providerServiceId: '44444444-4444-4444-8444-444444444444',
    };

    prisma.providerService.findUnique.mockResolvedValue({
      id: linkDto.providerServiceId,
      providerId: createDto.providerId,
      categoryId: createDto.categoryId,
    });
    const linked = await service.create(linkDto);
    expect(linked.providerServiceId).toBe(linkDto.providerServiceId);

    prisma.providerService.findUnique.mockResolvedValue(null);
    await expect(service.create(linkDto)).rejects.toBeInstanceOf(NotFoundException);

    prisma.providerService.findUnique.mockResolvedValue({
      id: linkDto.providerServiceId,
      providerId: 'other-provider',
      categoryId: createDto.categoryId,
    });
    await expect(service.create(linkDto)).rejects.toBeInstanceOf(BadRequestException);

    prisma.providerService.findUnique.mockResolvedValue({
      id: linkDto.providerServiceId,
      providerId: createDto.providerId,
      categoryId: 'other-category',
    });
    await expect(service.create(linkDto)).rejects.toBeInstanceOf(BadRequestException);
  });

  it('create schema: title and providerServiceId are optional, and a bad providerServiceId is rejected', () => {
    const { title: _title, ...withoutTitle } = createDto;
    expect(createServiceSchema.safeParse(withoutTitle).success).toBe(true);
    expect(
      createServiceSchema.safeParse({ ...createDto, providerServiceId: 'not-a-uuid' }).success,
    ).toBe(false);
    expect(
      createServiceSchema.safeParse({
        ...createDto,
        providerServiceId: '44444444-4444-4444-8444-444444444444',
      }).success,
    ).toBe(true);
    // Removed fields are stripped, never stored or echoed.
    const stripped = createServiceSchema.parse({
      ...createDto,
      serviceAreaId: '33333333-3333-4333-8333-333333333333',
      priceUnit: 'PER_HOUR',
    });
    expect(stripped).not.toHaveProperty('serviceAreaId');
    expect(stripped).not.toHaveProperty('priceUnit');
    expect(stripped.locationName).toBe('Depalpur');
  });

  it('findOne: rejects an unknown service', async () => {
    const prisma = makePrismaMock();
    prisma.service.findUnique.mockResolvedValue(null);
    const service = new ServicesService(prisma as unknown as PrismaService);

    await expect(service.findOne('missing')).rejects.toBeInstanceOf(NotFoundException);
  });

  it('findOne: returns a service whose provider user is ACTIVE, with a masked provider summary', async () => {
    const prisma = makePrismaMock();
    prisma.service.findUnique.mockResolvedValue({
      ...serviceRow(),
      provider: {
        id: 'provider-1',
        userId: 'user-1',
        profilePic: null,
        lat: 30.66,
        lng: 73.65,
        locationName: 'Depalpur',
        user: { id: 'user-1', name: 'Karigar', phone: '03001234567', status: 'ACTIVE' },
      },
    });
    const service = new ServicesService(prisma as unknown as PrismaService);

    const found = await service.findOne('service-1');

    expect(found.id).toBe('service-1');
    expect(found.locationName).toBe('Depalpur');
    // Detail carries the same provider summary as the list, with
    // the phone ALWAYS masked (unlock surfaces are booking/job).
    expect(found.provider).toEqual({
      id: 'provider-1',
      userId: 'user-1',
      name: 'Karigar',
      phone: 'masked',
      status: 'ACTIVE',
      profilePic: null,
      lat: 30.66,
      lng: 73.65,
      locationName: 'Depalpur',
    });
    const findArg = prisma.service.findUnique.mock.calls[0][0] as Record<string, unknown>;
    expect(findArg.include).toEqual({
      provider: {
        include: { user: { select: { id: true, name: true, phone: true, status: true } } },
      },
    });
  });

  it('findOne: a service whose provider user is SUSPENDED reads as not found', async () => {
    const prisma = makePrismaMock();
    prisma.service.findUnique.mockResolvedValue({
      ...serviceRow(),
      provider: { user: { status: 'SUSPENDED' } },
    });
    const service = new ServicesService(prisma as unknown as PrismaService);

    await expect(service.findOne('service-1')).rejects.toBeInstanceOf(NotFoundException);
  });

  it('update and remove: a suspended provider service can still be edited and deleted', async () => {
    const prisma = makePrismaMock();
    prisma.service.findUnique.mockResolvedValue(serviceRow());
    prisma.service.update.mockResolvedValue(serviceRow({ title: 'Edited' }));
    prisma.service.delete.mockResolvedValue(serviceRow());
    const service = new ServicesService(prisma as unknown as PrismaService);

    const updated = await service.update('service-1', { title: 'Edited' });
    expect(updated.title).toBe('Edited');
    // The internal existence check does not apply the
    // seeker-visibility rule, so it needs no provider join.
    const updateFindArg = prisma.service.findUnique.mock.calls[0][0] as Record<string, unknown>;
    expect(updateFindArg.include).toBeUndefined();

    const removed = await service.remove('service-1');
    expect(removed.id).toBe('service-1');
    expect(prisma.service.delete).toHaveBeenCalledWith({ where: { id: 'service-1' } });
  });

  it('update: changing the category while a profile link exists must keep link and category in agreement', async () => {
    const prisma = makePrismaMock();
    prisma.service.findUnique.mockResolvedValue(
      serviceRow({ providerServiceId: 'link-1', categoryId: createDto.categoryId }),
    );
    prisma.serviceCategory.findUnique.mockResolvedValue({ id: 'new-category' });
    prisma.providerService.findUnique.mockResolvedValue({
      id: 'link-1',
      providerId: 'provider-1',
      categoryId: createDto.categoryId,
    });
    const service = new ServicesService(prisma as unknown as PrismaService);

    await expect(
      service.update('service-1', { categoryId: 'new-category' }),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(prisma.service.update).not.toHaveBeenCalled();
  });

  it('update: a blank title is re-derived from the category, and a valid link change connects the row', async () => {
    const prisma = makePrismaMock();
    prisma.service.findUnique.mockResolvedValue(serviceRow());
    prisma.serviceCategory.findUnique.mockResolvedValue({ id: 'category-1', name: 'Plumber' });
    prisma.providerService.findUnique.mockResolvedValue({
      id: 'link-1',
      providerId: 'provider-1',
      categoryId: 'category-1',
    });
    prisma.service.update.mockImplementation(
      async ({ data }: { data: Record<string, unknown> }) => serviceRow({ ...data }),
    );
    const service = new ServicesService(prisma as unknown as PrismaService);

    await service.update('service-1', { title: '   ' });

    const updateArg = prisma.service.update.mock.calls[0][0] as {
      data: Record<string, unknown>;
    };
    expect(updateArg.data.title).toBe('Plumber');
    expect(updateArg.data).not.toHaveProperty('providerServiceId');

    await service.update('service-1', { providerServiceId: 'link-1' });

    const linkArg = prisma.service.update.mock.calls[1][0] as {
      data: Record<string, unknown>;
    };
    expect(linkArg.data.providerService).toEqual({ connect: { id: 'link-1' } });
  });

  it('findAll: passes the providerServiceId filter to the database', async () => {
    const prisma = makePrismaMock();
    prisma.service.findMany.mockResolvedValue([serviceRow()]);
    const service = new ServicesService(prisma as unknown as PrismaService);

    await service.findAll({ providerServiceId: 'link-1' });

    const where = prisma.service.findMany.mock.calls[0][0].where as Record<string, unknown>;
    expect(where.providerServiceId).toBe('link-1');
  });

  it('findAll: passes the filters to the database', async () => {
    const prisma = makePrismaMock();
    prisma.service.findMany.mockResolvedValue([serviceRow()]);
    const service = new ServicesService(prisma as unknown as PrismaService);

    const found = await service.findAll({ providerId: 'provider-1', status: 'ACTIVE' });

    expect(found).toHaveLength(1);
    const where = prisma.service.findMany.mock.calls[0][0].where as Record<string, unknown>;
    expect(where.providerId).toBe('provider-1');
    expect(where.status).toBe('ACTIVE');
  });

  it('findAll: excludes services whose provider user is not ACTIVE, via a relation filter', async () => {
    const prisma = makePrismaMock();
    prisma.service.findMany.mockResolvedValue([]);
    const service = new ServicesService(prisma as unknown as PrismaService);

    await service.findAll({ status: 'ACTIVE' });

    const where = prisma.service.findMany.mock.calls[0][0].where as Record<string, unknown>;
    expect(where.provider).toEqual({ is: { user: { is: { status: 'ACTIVE' } } } });
    expect(where.status).toBe('ACTIVE');
  });

  it('findAll: provider summary carries the provider user status', async () => {
    const prisma = makePrismaMock();
    prisma.service.findMany.mockResolvedValue([
      serviceRow({
        provider: {
          id: 'provider-1',
          userId: 'user-1',
          profilePic: null,
          lat: 30.66,
          lng: 73.65,
          locationName: 'Depalpur',
          user: { id: 'user-1', name: 'Karigar', phone: '03001234567', status: 'ACTIVE' },
        },
      }),
    ]);
    const service = new ServicesService(prisma as unknown as PrismaService);

    const found = await service.findAll({});

    expect(found[0].provider).toEqual({
      id: 'provider-1',
      userId: 'user-1',
      name: 'Karigar',
      // Always masked on service reads; reveal is booking/job only.
      phone: 'masked',
      status: 'ACTIVE',
      profilePic: null,
      // Saved provider location, for distance/map UI.
      lat: 30.66,
      lng: 73.65,
      locationName: 'Depalpur',
    });
    const findArg = prisma.service.findMany.mock.calls[0][0] as Record<string, unknown>;
    expect(findArg.include).toEqual({
      provider: {
        include: { user: { select: { id: true, name: true, phone: true, status: true } } },
      },
    });
  });

  it('findAll: mapper passes through a SUSPENDED status from a mocked row', async () => {
    const prisma = makePrismaMock();
    // The mock bypasses the real relation filter, which would
    // exclude a SUSPENDED provider; this asserts only that the
    // mapper passes the status value through unchanged.
    prisma.service.findMany.mockResolvedValue([
      serviceRow({
        provider: {
          id: 'provider-1',
          userId: 'user-1',
          profilePic: null,
          user: { id: 'user-1', name: 'Karigar', phone: '03001234567', status: 'SUSPENDED' },
        },
      }),
    ]);
    const service = new ServicesService(prisma as unknown as PrismaService);

    const found = await service.findAll({});

    expect(found[0].provider?.status).toBe('SUSPENDED');
    expect(found[0].provider?.phone).toBe('masked');
  });

  it('findAll: attaches every provider_services assignment (primary + secondary) as categories', async () => {
    const prisma = makePrismaMock();
    prisma.service.findMany.mockResolvedValue([
      serviceRow({ providerId: 'provider-1', categoryId: 'cat-electrician' }),
      serviceRow({ id: 'service-2', providerId: 'provider-2', categoryId: 'cat-plumber' }),
    ]);
    prisma.providerService.findMany.mockResolvedValue([
      {
        providerId: 'provider-1',
        categoryId: 'cat-electrician',
        isPrimary: true,
        subcategoryIds: ['sub-1'],
      },
      {
        providerId: 'provider-1',
        categoryId: 'cat-plumber',
        isPrimary: false,
        subcategoryIds: ['sub-2', 'sub-3'],
      },
      { providerId: 'provider-2', categoryId: 'cat-plumber', isPrimary: true, subcategoryIds: [] },
    ]);
    prisma.serviceSubcategory.findMany.mockResolvedValue([
      { id: 'sub-1', name: 'Fan lagwana' },
      { id: 'sub-2', name: 'Tap repair' },
    ]);
    const service = new ServicesService(prisma as unknown as PrismaService);

    const found = await service.findAll({ status: 'ACTIVE' });

    expect(found[0].categories).toEqual([
      { categoryId: 'cat-electrician', isPrimary: true, subcategoryIds: ['sub-1'], subcategoryNames: ['Fan lagwana'] },
      { categoryId: 'cat-plumber', isPrimary: false, subcategoryIds: ['sub-2', 'sub-3'], subcategoryNames: ['Tap repair'] },
    ]);
    expect(found[1].categories).toEqual([
      { categoryId: 'cat-plumber', isPrimary: true, subcategoryIds: [], subcategoryNames: [] },
    ]);
    // One grouped read for both providers, not one per row.
    expect(prisma.providerService.findMany).toHaveBeenCalledTimes(1);
    // The single bookable row per provider is unchanged.
    expect(found[0].categoryId).toBe('cat-electrician');
  });

  it('findAll: a provider with no profile rows gets an empty categories list', async () => {
    const prisma = makePrismaMock();
    prisma.service.findMany.mockResolvedValue([serviceRow()]);
    prisma.providerService.findMany.mockResolvedValue([]);
    const service = new ServicesService(prisma as unknown as PrismaService);

    const found = await service.findAll({});

    expect(found[0].categories).toEqual([]);
  });

  it('findOne: attaches the provider assignments on the detail read', async () => {
    const prisma = makePrismaMock();
    prisma.service.findUnique.mockResolvedValue(
      serviceRow({
        providerId: 'provider-1',
        categoryId: 'cat-electrician',
        provider: {
          id: 'provider-1',
          userId: 'user-1',
          profilePic: null,
          lat: 30.66,
          lng: 73.65,
          locationName: 'Depalpur',
          user: { id: 'user-1', name: 'Karigar', phone: '03001234567', status: 'ACTIVE' },
        },
      }),
    );
    prisma.providerService.findMany.mockResolvedValue([
      {
        providerId: 'provider-1',
        categoryId: 'cat-electrician',
        isPrimary: true,
        subcategoryIds: [],
      },
      {
        providerId: 'provider-1',
        categoryId: 'cat-plumber',
        isPrimary: false,
        subcategoryIds: ['sub-2'],
      },
    ]);
    const service = new ServicesService(prisma as unknown as PrismaService);

    const found = await service.findOne('service-1');

    expect(found.categories).toEqual([
      { categoryId: 'cat-electrician', isPrimary: true, subcategoryIds: [], subcategoryNames: [] },
      { categoryId: 'cat-plumber', isPrimary: false, subcategoryIds: ['sub-2'], subcategoryNames: [] },
    ]);
    expect(found.provider?.phone).toBe('masked');
    expect(found.provider?.locationName).toBe('Depalpur');
  });
});
