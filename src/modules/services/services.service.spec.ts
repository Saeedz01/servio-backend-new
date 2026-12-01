import { ConflictException, NotFoundException } from '@nestjs/common';
import { ServicesService } from './services.service.js';
import type { PrismaService } from '../../prisma/prisma.service.js';

// A fake PrismaService: every database method is a vi.fn() the test
// controls. No real database is touched.
function makePrismaMock() {
  return {
    provider: { findUnique: vi.fn() },
    serviceCategory: { findUnique: vi.fn(), findMany: vi.fn() },
    serviceArea: { findUnique: vi.fn(), findMany: vi.fn() },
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
    lat: 0,
    lng: 0,
    radiusKm: 10,
    priceAmount: 0,
    priceUnit: 'PER_VISIT',
    availability: {},
    status: 'DRAFT',
    categoryId: 'category-1',
    specialty: [],
    serviceAreaId: 'area-1',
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
  serviceAreaId: '33333333-3333-4333-8333-333333333333',
};

describe('ServicesService', () => {
  it('create: rejects an unknown provider', async () => {
    const prisma = makePrismaMock();
    prisma.provider.findUnique.mockResolvedValue(null);
    const service = new ServicesService(prisma as unknown as PrismaService);

    await expect(service.create(createDto)).rejects.toBeInstanceOf(NotFoundException);
  });

  it('create: rejects a fourth service for a provider', async () => {
    const prisma = makePrismaMock();
    prisma.provider.findUnique.mockResolvedValue({ id: 'provider-1' });
    prisma.serviceCategory.findUnique.mockResolvedValue({ id: 'category-1' });
    prisma.serviceArea.findUnique.mockResolvedValue({ id: 'area-1' });
    prisma.service.count.mockResolvedValue(3);
    const service = new ServicesService(prisma as unknown as PrismaService);

    await expect(service.create(createDto)).rejects.toBeInstanceOf(ConflictException);
  });

  it('create: fills in defaults for availability and status', async () => {
    const prisma = makePrismaMock();
    prisma.provider.findUnique.mockResolvedValue({ id: 'provider-1' });
    prisma.serviceCategory.findUnique.mockResolvedValue({ id: 'category-1' });
    prisma.serviceArea.findUnique.mockResolvedValue({ id: 'area-1' });
    prisma.service.count.mockResolvedValue(0);
    prisma.service.create.mockImplementation(
      async ({ data }: { data: Record<string, unknown> }) => serviceRow({ ...data }),
    );
    const service = new ServicesService(prisma as unknown as PrismaService);

    const created = await service.create(createDto);

    expect(created.availability).toEqual({});
    expect(created.status).toBe('DRAFT');
    expect(created.priceAmount).toBe(0);
  });

  it('findOne: rejects an unknown service', async () => {
    const prisma = makePrismaMock();
    prisma.service.findUnique.mockResolvedValue(null);
    const service = new ServicesService(prisma as unknown as PrismaService);

    await expect(service.findOne('missing')).rejects.toBeInstanceOf(NotFoundException);
  });

  it('findOne: returns a service whose provider user is ACTIVE, with the pre-existing shape', async () => {
    const prisma = makePrismaMock();
    prisma.service.findUnique.mockResolvedValue({
      ...serviceRow(),
      provider: { user: { status: 'ACTIVE' } },
    });
    const service = new ServicesService(prisma as unknown as PrismaService);

    const found = await service.findOne('service-1');

    expect(found.id).toBe('service-1');
    // The status-check join is stripped: no provider summary is
    // added to the shape findOne returned before.
    expect(found.provider).toBeUndefined();
    const findArg = prisma.service.findUnique.mock.calls[0][0] as Record<string, unknown>;
    expect(findArg.include).toEqual({
      provider: { include: { user: { select: { status: true } } } },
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
      phone: '03001234567',
      status: 'ACTIVE',
      profilePic: null,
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
    expect(found[0].provider?.phone).toBe('03001234567');
  });
});
