import { describe, expect, it, vi } from 'vitest';
import { ProviderServicesService } from './provider-services.service.js';
import { replaceWorkAreasSchema } from './dto/work-areas.dto.js';

function setup(found = true) {
  const prisma = {
    provider: { findUnique: vi.fn().mockResolvedValue(found ? { id: 'p1' } : null) },
    providerArea: {
      deleteMany: vi.fn().mockReturnValue('del'),
      createMany: vi.fn().mockReturnValue('add'),
      findMany: vi.fn().mockResolvedValue([{ id: 'a1', name: 'Lahore', lat: 31.52, lng: 74.35, radiusKm: 20 }]),
    },
    $transaction: vi.fn().mockResolvedValue([]),
  };
  return { prisma, service: new ProviderServicesService(prisma as never) };
}

describe('work areas', () => {
  it('replaces the whole list and returns it', async () => {
    const { prisma, service } = setup();
    const out = await service.replaceWorkAreas('p1', { areas: [{ name: ' Lahore ', lat: 31.52, lng: 74.35, radiusKm: 20 }] });
    expect(prisma.providerArea.deleteMany).toHaveBeenCalledWith({ where: { providerId: 'p1' } });
    expect(prisma.providerArea.createMany).toHaveBeenCalledWith({ data: [{ name: 'Lahore', lat: 31.52, lng: 74.35, radiusKm: 20, providerId: 'p1' }] });
    expect(prisma.$transaction).toHaveBeenCalledWith(['del', 'add']);
    expect(out.areas[0]).toMatchObject({ id: 'a1', name: 'Lahore' });
  });

  it('refuses an unknown provider', async () => {
    const { service } = setup(false);
    await expect(service.replaceWorkAreas('nope', { areas: [] })).rejects.toThrow('Provider not found.');
  });

  it('allows at most 3 areas, 50 km each, and a real pin', () => {
    const a = { name: 'Lahore', lat: 31.52, lng: 74.35, radiusKm: 20 };
    expect(replaceWorkAreasSchema.safeParse({ areas: [a, a, a] }).success).toBe(true);
    expect(replaceWorkAreasSchema.safeParse({ areas: [a, a, a, a] }).success).toBe(false);
    expect(replaceWorkAreasSchema.safeParse({ areas: [{ ...a, radiusKm: 51 }] }).success).toBe(false);
    expect(replaceWorkAreasSchema.safeParse({ areas: [{ ...a, lat: 0, lng: 0 }] }).success).toBe(false);
  });
});
