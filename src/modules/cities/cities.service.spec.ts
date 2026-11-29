import { NotFoundException } from '@nestjs/common';
import { CitiesService } from './cities.service.js';
import type { PrismaService } from '../../prisma/prisma.service.js';

// A fake PrismaService: every database method is a vi.fn() the test
// controls. No real database is touched.
function makePrismaMock() {
  return {
    serviceCity: { findMany: vi.fn(), findUnique: vi.fn() },
  };
}

function cityRow(overrides: Record<string, unknown> = {}) {
  return {
    id: 'city-1',
    name: 'Depalpur',
    nameRoman: 'Depalpur',
    slug: 'depalpur',
    isActive: true,
    createdAt: new Date(),
    updatedAt: new Date(),
    ...overrides,
  };
}

describe('CitiesService', () => {
  it('findAll: returns cities ordered by name', async () => {
    const prisma = makePrismaMock();
    prisma.serviceCity.findMany.mockResolvedValue([cityRow()]);
    const service = new CitiesService(prisma as unknown as PrismaService);

    const cities = await service.findAll();

    expect(cities).toHaveLength(1);
    expect(cities[0].slug).toBe('depalpur');
    expect(prisma.serviceCity.findMany).toHaveBeenCalledWith({ orderBy: { name: 'asc' } });
  });

  it('findOne: returns the city, and rejects an unknown id', async () => {
    const prisma = makePrismaMock();
    prisma.serviceCity.findUnique.mockResolvedValue(cityRow());
    const service = new CitiesService(prisma as unknown as PrismaService);

    const city = await service.findOne('city-1');
    expect(city.name).toBe('Depalpur');

    prisma.serviceCity.findUnique.mockResolvedValue(null);
    await expect(service.findOne('missing')).rejects.toBeInstanceOf(NotFoundException);
  });
});
