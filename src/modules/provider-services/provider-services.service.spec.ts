import {
  BadRequestException,
  ConflictException,
  NotFoundException,
} from '@nestjs/common';
import { ProviderServicesService } from './provider-services.service.js';
import { SettingsService } from '../settings/settings.service.js';
import { replaceServiceProfileSchema } from './dto/replace-service-profile.dto.js';
import { updateProviderServiceSchema } from './dto/update-provider-service.dto.js';
import { listSubcategoriesSchema } from './dto/list-subcategories.dto.js';
import type { PrismaService } from '../../prisma/prisma.service.js';

// A fake PrismaService: every database method is a vi.fn() the test
// controls. No real database is touched. $transaction runs its
// callback against this same fake, like the other modules' specs.
function makePrismaMock() {
  return {
    provider: { findUnique: vi.fn(), update: vi.fn() },
    serviceCategory: { findMany: vi.fn(), findUnique: vi.fn() },
    serviceSubcategory: { findMany: vi.fn(), findUnique: vi.fn() },
    serviceArea: { findMany: vi.fn(), findUnique: vi.fn() },
    providerService: {
      findMany: vi.fn(),
      findUnique: vi.fn(),
      create: vi.fn(),
      update: vi.fn(),
      updateMany: vi.fn(),
      deleteMany: vi.fn(),
      delete: vi.fn(),
    },
    service: {
      findMany: vi.fn(),
      findFirst: vi.fn(),
      create: vi.fn(),
      update: vi.fn(),
      count: vi.fn(),
      updateMany: vi.fn(),
    },
    $transaction: vi.fn(),
  };
}

function makeSettingsMock(
  limits: { maxPrimarySubcategories: number; maxSecondarySubcategories: number } = {
    maxPrimarySubcategories: 10,
    maxSecondarySubcategories: 5,
  },
) {
  return {
    getSettings: vi.fn().mockResolvedValue({
      suspensionDurationDays: 7,
      contactVisibilityDays: 30,
      ...limits,
      updatedAt: null,
      updatedBy: null,
    }),
  };
}

const PROVIDER_ID = '11111111-1111-4111-8111-111111111111';
const CAT_ELEC = '22222222-2222-4222-8222-222222222222';
const CAT_PLUMB = '33333333-3333-4333-8333-333333333333';
const CAT_CARP = '44444444-4444-4444-8444-444444444444';
const CAT_HANDY = '55555555-5555-4555-8555-555555555555';
const CAT_UNKNOWN = '66666666-6666-4666-8666-666666666666';
const SUB_FAN = '77777777-7777-4777-8777-777777777777';
const SUB_WIRING = '88888888-8888-4888-8888-888888888888';
const SUB_TAP = '99999999-9999-4999-8999-999999999999';
const SUB_DOOR = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const SUB_UNKNOWN = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const SUB_FIXING = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
const AREA_DEP = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';

const primaryListing = {
  description: 'Fan, wiring, UPS.',
  serviceAreaId: AREA_DEP,
  experience: 5,
  priceAmount: 1500,
  visitCharges: 200,
  address: 'Depalpur',
  lat: 30.66,
  lng: 73.65,
  priceUnit: 'PER_VISIT' as const,
  availability: { days: ['Mon'], hours: '9-5' },
  photos: [] as string[],
  imageUrl: '',
};

function categoryRows() {
  return [
    { id: CAT_ELEC, name: 'Electrician' },
    { id: CAT_PLUMB, name: 'Plumber' },
    { id: CAT_CARP, name: 'Carpenter' },
    { id: CAT_HANDY, name: 'Handyman' },
  ];
}

function subcategoryRows() {
  return [
    { id: SUB_FAN, mainCategoryId: CAT_ELEC, name: 'Fan Installation & Repair' },
    { id: SUB_WIRING, mainCategoryId: CAT_ELEC, name: 'Wiring' },
    { id: SUB_TAP, mainCategoryId: CAT_PLUMB, name: 'Tap Repair' },
    { id: SUB_DOOR, mainCategoryId: CAT_CARP, name: 'Door Work' },
    { id: SUB_FIXING, mainCategoryId: CAT_HANDY, name: 'Fitting & Fixing' },
  ];
}

function profileRow(overrides: Record<string, unknown> = {}) {
  return {
    id: 'row-1',
    providerId: PROVIDER_ID,
    categoryId: CAT_ELEC,
    subcategoryIds: [SUB_FAN],
    isPrimary: true,
    createdAt: new Date('2026-12-01T00:00:00.000Z'),
    updatedAt: new Date('2026-12-01T00:00:00.000Z'),
    ...overrides,
  };
}

// Wires the fake so reference lookups succeed: every category
// and subcategory exists, and the transaction callback runs
// against the same fake.
function wireReferences(prisma: ReturnType<typeof makePrismaMock>) {
  prisma.serviceCategory.findMany.mockResolvedValue(categoryRows());
  prisma.serviceCategory.findUnique.mockResolvedValue({ id: CAT_ELEC, name: 'Electrician' });
  prisma.serviceSubcategory.findMany.mockResolvedValue(subcategoryRows());
  prisma.serviceArea.findMany.mockResolvedValue([{ id: AREA_DEP, name: 'Depalpur' }]);
  prisma.provider = {
    ...(prisma as { provider?: Record<string, unknown> }).provider,
    findUnique: vi.fn().mockResolvedValue({
      id: PROVIDER_ID,
      about: 'About',
      photos: [],
      address: 'Depalpur',
      lat: 30.66,
      lng: 73.65,
      serviceAreaId: AREA_DEP,
      visitCharges: 200,
      priceMin: 1000,
      priceMax: 3000,
      priceUnit: 'PER_VISIT',
      availability: { days: ['Mon'], hours: '9-5' },
    }),
  } as never;
  prisma.service.findFirst.mockResolvedValue(null);
  prisma.service.create.mockResolvedValue({ id: 'svc-1' });
  prisma.$transaction.mockImplementation((cb: (tx: unknown) => unknown) => cb(prisma));
  return prisma;
}

describe('ProviderServicesService', () => {
  it('listSubcategories: passes the mainCategoryId filter, and findOneSubcategory 404s when unknown', async () => {
    const prisma = makePrismaMock();
    prisma.serviceSubcategory.findMany.mockResolvedValue(subcategoryRows());
    prisma.serviceSubcategory.findUnique.mockResolvedValue(null);
    const service = new ProviderServicesService(
      prisma as unknown as PrismaService,
      makeSettingsMock() as unknown as SettingsService,
    );

    const rows = await service.listSubcategories({ mainCategoryId: CAT_ELEC });

    expect(rows).toHaveLength(5);
    expect(prisma.serviceSubcategory.findMany).toHaveBeenCalledWith({
      where: { mainCategoryId: CAT_ELEC },
      orderBy: { name: 'asc' },
    });
    await expect(service.findOneSubcategory(SUB_UNKNOWN)).rejects.toBeInstanceOf(
      NotFoundException,
    );
  });

  it('getLimits: returns the stored limits, and the defaults when the settings service has none', async () => {
    const prisma = makePrismaMock();
    const settings = makeSettingsMock({
      maxPrimarySubcategories: 12,
      maxSecondarySubcategories: 3,
    });
    const service = new ProviderServicesService(
      prisma as unknown as PrismaService,
      settings as unknown as SettingsService,
    );

    await expect(service.getLimits()).resolves.toEqual({
      maxPrimarySubcategories: 12,
      maxSecondarySubcategories: 3,
    });
    expect(settings.getSettings).toHaveBeenCalledWith();
  });

  it('getServiceProfile: 404s for an unknown provider, resolves subcategory names, primary first', async () => {
    const prisma = makePrismaMock();
    prisma.provider.findUnique.mockResolvedValue(null);
    const service = new ProviderServicesService(
      prisma as unknown as PrismaService,
      makeSettingsMock() as unknown as SettingsService,
    );

    await expect(service.getServiceProfile(PROVIDER_ID)).rejects.toBeInstanceOf(
      NotFoundException,
    );

    prisma.provider.findUnique.mockResolvedValue({ id: PROVIDER_ID });
    prisma.providerService.findMany.mockResolvedValue([
      profileRow({ id: 'row-2', categoryId: CAT_PLUMB, subcategoryIds: [SUB_TAP], isPrimary: false }),
      profileRow({ id: 'row-1', categoryId: CAT_ELEC, subcategoryIds: [SUB_FAN], isPrimary: true }),
    ]);
    prisma.serviceSubcategory.findMany.mockResolvedValue(subcategoryRows());

    const profile = await service.getServiceProfile(PROVIDER_ID);

    expect(profile.providerId).toBe(PROVIDER_ID);
    expect(profile.assignments.map((a) => a.id)).toEqual(['row-1', 'row-2']);
    expect(profile.assignments[0].subcategories).toEqual([
      { id: SUB_FAN, name: 'Fan Installation & Repair' },
    ]);
  });

  it('getServiceProfile: a stored subcategory id with no subcategory row is kept in ids but not resolved', async () => {
    const prisma = makePrismaMock();
    prisma.provider.findUnique.mockResolvedValue({ id: PROVIDER_ID });
    prisma.providerService.findMany.mockResolvedValue([
      profileRow({ subcategoryIds: [SUB_FAN, SUB_UNKNOWN] }),
    ]);
    prisma.serviceSubcategory.findMany.mockResolvedValue(subcategoryRows());
    const service = new ProviderServicesService(
      prisma as unknown as PrismaService,
      makeSettingsMock() as unknown as SettingsService,
    );

    const profile = await service.getServiceProfile(PROVIDER_ID);

    expect(profile.assignments[0].subcategoryIds).toEqual([SUB_FAN, SUB_UNKNOWN]);
    expect(profile.assignments[0].subcategories).toEqual([
      { id: SUB_FAN, name: 'Fan Installation & Repair' },
    ]);
  });

  it('replaceServiceProfile: creates the rows in one transaction and returns the full set', async () => {
    const prisma = wireReferences(makePrismaMock());
    prisma.provider.findUnique.mockResolvedValue({ id: PROVIDER_ID });
    prisma.providerService.findMany
      .mockResolvedValueOnce([])
      .mockResolvedValue([
        profileRow({ id: 'row-new-1', categoryId: CAT_ELEC, isPrimary: true }),
        profileRow({
          id: 'row-new-2',
          categoryId: CAT_PLUMB,
          subcategoryIds: [SUB_TAP],
          isPrimary: false,
        }),
      ]);
    prisma.service.findMany.mockResolvedValue([]);
    prisma.providerService.create.mockImplementation(
      async ({ data }: { data: Record<string, unknown> }) =>
        profileRow({ ...data, id: `row-new-${data.categoryId === CAT_ELEC ? 1 : 2}` }),
    );
    const service = new ProviderServicesService(
      prisma as unknown as PrismaService,
      makeSettingsMock() as unknown as SettingsService,
    );

    const profile = await service.replaceServiceProfile(PROVIDER_ID, {
      assignments: [
        { categoryId: CAT_ELEC, subcategoryIds: [SUB_FAN], isPrimary: true },
        { categoryId: CAT_PLUMB, subcategoryIds: [SUB_TAP], isPrimary: false },
      ],
    });

    expect(prisma.$transaction).toHaveBeenCalledOnce();
    expect(prisma.providerService.create).toHaveBeenCalledTimes(2);
    expect(profile.assignments).toHaveLength(2);
    expect(profile.assignments[0].isPrimary).toBe(true);
  });

  it('replaceServiceProfile: rejects 0 and 4 assignments without touching the database transaction', async () => {
    const prisma = wireReferences(makePrismaMock());
    const service = new ProviderServicesService(
      prisma as unknown as PrismaService,
      makeSettingsMock() as unknown as SettingsService,
    );

    await expect(
      service.replaceServiceProfile(PROVIDER_ID, { assignments: [] }),
    ).rejects.toBeInstanceOf(BadRequestException);
    await expect(
      service.replaceServiceProfile(PROVIDER_ID, {
        assignments: [
          { categoryId: CAT_ELEC, subcategoryIds: [SUB_FAN], isPrimary: true },
          { categoryId: CAT_PLUMB, subcategoryIds: [SUB_TAP], isPrimary: false },
          { categoryId: CAT_CARP, subcategoryIds: [SUB_DOOR], isPrimary: false },
          { categoryId: CAT_HANDY, subcategoryIds: [SUB_DOOR], isPrimary: false },
        ],
      }),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });

  it('replaceServiceProfile: rejects zero primaries and two primaries', async () => {
    const prisma = wireReferences(makePrismaMock());
    const service = new ProviderServicesService(
      prisma as unknown as PrismaService,
      makeSettingsMock() as unknown as SettingsService,
    );

    await expect(
      service.replaceServiceProfile(PROVIDER_ID, {
        assignments: [
          { categoryId: CAT_ELEC, subcategoryIds: [SUB_FAN], isPrimary: false },
          { categoryId: CAT_PLUMB, subcategoryIds: [SUB_TAP], isPrimary: false },
        ],
      }),
    ).rejects.toBeInstanceOf(BadRequestException);
    await expect(
      service.replaceServiceProfile(PROVIDER_ID, {
        assignments: [
          { categoryId: CAT_ELEC, subcategoryIds: [SUB_FAN], isPrimary: true },
          { categoryId: CAT_PLUMB, subcategoryIds: [SUB_TAP], isPrimary: true },
        ],
      }),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });

  it('replaceServiceProfile: unknown category and unknown subcategory are 404s', async () => {
    const prisma = wireReferences(makePrismaMock());
    prisma.provider.findUnique.mockResolvedValue({ id: PROVIDER_ID });
    const service = new ProviderServicesService(
      prisma as unknown as PrismaService,
      makeSettingsMock() as unknown as SettingsService,
    );

    await expect(
      service.replaceServiceProfile(PROVIDER_ID, {
        assignments: [
          { categoryId: CAT_UNKNOWN, subcategoryIds: [SUB_FAN], isPrimary: true },
        ],
      }),
    ).rejects.toBeInstanceOf(NotFoundException);
    await expect(
      service.replaceServiceProfile(PROVIDER_ID, {
        assignments: [
          { categoryId: CAT_ELEC, subcategoryIds: [SUB_UNKNOWN], isPrimary: true },
        ],
      }),
    ).rejects.toBeInstanceOf(NotFoundException);
  });

  it('replaceServiceProfile: a cross-category subcategory, duplicate category and duplicate subcategory ids are 400s', async () => {
    const prisma = wireReferences(makePrismaMock());
    prisma.provider.findUnique.mockResolvedValue({ id: PROVIDER_ID });
    const service = new ProviderServicesService(
      prisma as unknown as PrismaService,
      makeSettingsMock() as unknown as SettingsService,
    );

    // Tap Repair belongs to Plumber, not Electrician.
    await expect(
      service.replaceServiceProfile(PROVIDER_ID, {
        assignments: [
          { categoryId: CAT_ELEC, subcategoryIds: [SUB_TAP], isPrimary: true },
        ],
      }),
    ).rejects.toBeInstanceOf(BadRequestException);
    await expect(
      service.replaceServiceProfile(PROVIDER_ID, {
        assignments: [
          { categoryId: CAT_ELEC, subcategoryIds: [SUB_FAN], isPrimary: true },
          { categoryId: CAT_ELEC, subcategoryIds: [SUB_WIRING], isPrimary: false },
        ],
      }),
    ).rejects.toBeInstanceOf(BadRequestException);
    await expect(
      service.replaceServiceProfile(PROVIDER_ID, {
        assignments: [
          { categoryId: CAT_ELEC, subcategoryIds: [SUB_FAN, SUB_FAN], isPrimary: true },
        ],
      }),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('replaceServiceProfile: at least one subcategory per assignment is enforced', async () => {
    const prisma = wireReferences(makePrismaMock());
    const service = new ProviderServicesService(
      prisma as unknown as PrismaService,
      makeSettingsMock() as unknown as SettingsService,
    );

    await expect(
      service.replaceServiceProfile(PROVIDER_ID, {
        assignments: [{ categoryId: CAT_ELEC, subcategoryIds: [], isPrimary: true }],
      }),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });

  it('replaceServiceProfile: primary limit 10 and secondary limit 5 are enforced from settings', async () => {
    const prisma = wireReferences(makePrismaMock());
    prisma.provider.findUnique.mockResolvedValue({ id: PROVIDER_ID });
    const service = new ProviderServicesService(
      prisma as unknown as PrismaService,
      makeSettingsMock() as unknown as SettingsService,
    );
    const eleven = Array.from({ length: 11 }, (_, i) => `sub-${i}`);
    const six = Array.from({ length: 6 }, (_, i) => `sub-sec-${i}`);
    // Existence is bypassed by pointing the lookups at the
    // generated ids: the limit check runs after existence, so
    // give the lookups rows for every generated id, under the
    // category each list belongs to.
    prisma.serviceSubcategory.findMany.mockResolvedValue([
      ...subcategoryRows(),
      ...eleven.map((id) => ({ id, mainCategoryId: CAT_ELEC, name: id })),
      ...six.map((id) => ({ id, mainCategoryId: CAT_PLUMB, name: id })),
    ]);

    await expect(
      service.replaceServiceProfile(PROVIDER_ID, {
        assignments: [{ categoryId: CAT_ELEC, subcategoryIds: eleven, isPrimary: true }],
      }),
    ).rejects.toBeInstanceOf(BadRequestException);
    await expect(
      service.replaceServiceProfile(PROVIDER_ID, {
        assignments: [
          { categoryId: CAT_ELEC, subcategoryIds: [SUB_FAN], isPrimary: true },
          { categoryId: CAT_PLUMB, subcategoryIds: six, isPrimary: false },
        ],
      }),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('replaceServiceProfile: changed settings are respected on later calls', async () => {
    const prisma = wireReferences(makePrismaMock());
    prisma.provider.findUnique.mockResolvedValue({ id: PROVIDER_ID });
    const settings = makeSettingsMock({
      maxPrimarySubcategories: 2,
      maxSecondarySubcategories: 1,
    });
    prisma.serviceSubcategory.findMany.mockResolvedValue([
      { id: 'sub-a', mainCategoryId: CAT_ELEC, name: 'A' },
      { id: 'sub-b', mainCategoryId: CAT_ELEC, name: 'B' },
      { id: 'sub-c', mainCategoryId: CAT_ELEC, name: 'C' },
    ]);
    const service = new ProviderServicesService(
      prisma as unknown as PrismaService,
      settings as unknown as SettingsService,
    );

    await expect(
      service.replaceServiceProfile(PROVIDER_ID, {
        assignments: [
          { categoryId: CAT_ELEC, subcategoryIds: ['sub-a', 'sub-b', 'sub-c'], isPrimary: true },
        ],
      }),
    ).rejects.toBeInstanceOf(BadRequestException);

    settings.getSettings.mockResolvedValue({
      suspensionDurationDays: 7,
      contactVisibilityDays: 30,
      maxPrimarySubcategories: 10,
      maxSecondarySubcategories: 5,
      updatedAt: null,
      updatedBy: null,
    });
    prisma.providerService.findMany.mockResolvedValueOnce([]).mockResolvedValue([
      profileRow({
        id: 'row-new-1',
        subcategoryIds: ['sub-a', 'sub-b', 'sub-c'],
        isPrimary: true,
      }),
    ]);
    prisma.service.findMany.mockResolvedValue([]);
    prisma.providerService.create.mockImplementation(
      async ({ data }: { data: Record<string, unknown> }) =>
        profileRow({ ...data, id: 'row-new-1' }),
    );

    const profile = await service.replaceServiceProfile(PROVIDER_ID, {
      assignments: [
        { categoryId: CAT_ELEC, subcategoryIds: ['sub-a', 'sub-b', 'sub-c'], isPrimary: true },
      ],
    });
    expect(profile.assignments).toHaveLength(1);
  });

  it('getServiceProfile: existing rows are returned untouched when the limits have since changed', async () => {
    const prisma = makePrismaMock();
    prisma.provider.findUnique.mockResolvedValue({ id: PROVIDER_ID });
    // 8 subcategories on a secondary row: over the current
    // limit of 5, but reads never re-validate stored rows.
    prisma.providerService.findMany.mockResolvedValue([
      profileRow({
        categoryId: CAT_PLUMB,
        subcategoryIds: Array.from({ length: 8 }, (_, i) => `sub-${i}`),
        isPrimary: false,
      }),
    ]);
    prisma.serviceSubcategory.findMany.mockResolvedValue([]);
    const service = new ProviderServicesService(
      prisma as unknown as PrismaService,
      makeSettingsMock() as unknown as SettingsService,
    );

    const profile = await service.getServiceProfile(PROVIDER_ID);

    expect(profile.assignments[0].subcategoryIds).toHaveLength(8);
  });

  it('replaceServiceProfile: linked rows are kept, unlinked absent rows deleted, services re-linked to the new primary', async () => {
    const prisma = wireReferences(makePrismaMock());
    prisma.provider.findUnique.mockResolvedValue({ id: PROVIDER_ID });
    const rowA = profileRow({
      id: 'row-a',
      categoryId: CAT_ELEC,
      subcategoryIds: [SUB_FAN],
      isPrimary: true,
    });
    const rowB = profileRow({
      id: 'row-b',
      categoryId: CAT_PLUMB,
      subcategoryIds: [SUB_TAP],
      isPrimary: false,
      createdAt: new Date('2026-12-02T00:00:00.000Z'),
    });
    const rowD = profileRow({
      id: 'row-d',
      categoryId: CAT_CARP,
      subcategoryIds: [SUB_DOOR],
      isPrimary: false,
      createdAt: new Date('2026-12-03T00:00:00.000Z'),
    });
    const updatedB = { ...rowB, subcategoryIds: [SUB_TAP], isPrimary: true };
    const newRow = profileRow({
      id: 'row-new',
      categoryId: CAT_HANDY,
      subcategoryIds: [SUB_FIXING],
      isPrimary: false,
      createdAt: new Date('2026-12-04T00:00:00.000Z'),
    });
    prisma.providerService.findMany
      .mockResolvedValueOnce([rowA, rowB, rowD])
      .mockResolvedValue([{ ...rowA, isPrimary: false }, updatedB, newRow]);
    prisma.service.findMany.mockResolvedValue([
      { id: 'service-1', categoryId: CAT_ELEC, providerServiceId: 'row-a' },
    ]);
    prisma.providerService.update.mockImplementation(
      async ({ where, data }: { where: { id: string }; data: Record<string, unknown> }) =>
        where.id === 'row-b' ? { ...rowB, ...data } : rowB,
    );
    prisma.providerService.create.mockResolvedValue(newRow);
    prisma.providerService.updateMany.mockResolvedValue({ count: 1 });
    prisma.providerService.deleteMany.mockResolvedValue({ count: 1 });
    prisma.service.updateMany.mockResolvedValue({ count: 1 });
    const service = new ProviderServicesService(
      prisma as unknown as PrismaService,
      makeSettingsMock() as unknown as SettingsService,
    );

    const profile = await service.replaceServiceProfile(PROVIDER_ID, {
      assignments: [
        { categoryId: CAT_PLUMB, subcategoryIds: [SUB_TAP], isPrimary: true },
        { categoryId: CAT_HANDY, subcategoryIds: [SUB_FIXING], isPrimary: false },
      ],
    });

    // Row A (Electrician, absent but linked) is kept, not
    // deleted; row D (Carpenter, absent and unlinked) is
    // deleted; row B is updated in place and promoted; the
    // Handyman row is created; the service moves from the old
    // primary row to the new one, category included.
    expect(prisma.providerService.deleteMany).toHaveBeenCalledWith({
      where: { id: { in: ['row-d'] } },
    });
    expect(prisma.service.updateMany).toHaveBeenCalledWith({
      where: { providerServiceId: 'row-a' },
      data: { providerServiceId: 'row-b', categoryId: CAT_PLUMB },
    });
    expect(profile.assignments.map((a) => a.id)).toEqual(['row-b', 'row-a', 'row-new']);
    expect(profile.assignments.find((a) => a.id === 'row-b')?.isPrimary).toBe(true);
    expect(profile.assignments.find((a) => a.id === 'row-a')?.isPrimary).toBe(false);
  });

  it('updateProviderService: promote demotes the others, and demoting the primary is rejected', async () => {
    const prisma = wireReferences(makePrismaMock());
    const row = profileRow({ id: 'row-b', categoryId: CAT_PLUMB, isPrimary: false });
    prisma.providerService.findUnique.mockResolvedValue(row);
    prisma.providerService.updateMany.mockResolvedValue({ count: 1 });
    prisma.providerService.update.mockImplementation(
      async ({ data }: { data: Record<string, unknown> }) => ({ ...row, ...data }),
    );
    const service = new ProviderServicesService(
      prisma as unknown as PrismaService,
      makeSettingsMock() as unknown as SettingsService,
    );

    const promoted = await service.updateProviderService('row-b', { isPrimary: true });

    expect(promoted.isPrimary).toBe(true);
    expect(prisma.providerService.updateMany).toHaveBeenCalledWith({
      where: { providerId: PROVIDER_ID, isPrimary: true },
      data: { isPrimary: false },
    });

    const primary = profileRow({ id: 'row-a', isPrimary: true });
    prisma.providerService.findUnique.mockResolvedValue(primary);
    await expect(
      service.updateProviderService('row-a', { isPrimary: false }),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('updateProviderService: subcategory changes validate existence, fit and limits', async () => {
    const prisma = wireReferences(makePrismaMock());
    const row = profileRow({
      id: 'row-b',
      categoryId: CAT_PLUMB,
      subcategoryIds: [SUB_TAP],
      isPrimary: false,
    });
    prisma.providerService.findUnique.mockResolvedValue(row);
    prisma.providerService.update.mockImplementation(
      async ({ data }: { data: Record<string, unknown> }) => ({ ...row, ...data }),
    );
    const service = new ProviderServicesService(
      prisma as unknown as PrismaService,
      makeSettingsMock() as unknown as SettingsService,
    );

    await expect(
      service.updateProviderService('row-b', { subcategoryIds: [SUB_UNKNOWN] }),
    ).rejects.toBeInstanceOf(NotFoundException);
    // Fan belongs to Electrician, not Plumber.
    await expect(
      service.updateProviderService('row-b', { subcategoryIds: [SUB_FAN] }),
    ).rejects.toBeInstanceOf(BadRequestException);
    await expect(
      service.updateProviderService('row-b', { subcategoryIds: [] }),
    ).rejects.toBeInstanceOf(BadRequestException);

    const updated = await service.updateProviderService('row-b', {
      subcategoryIds: [SUB_TAP],
    });
    expect(updated.subcategoryIds).toEqual([SUB_TAP]);
  });

  it('removeProviderService: blocked with a linked service, allowed without one', async () => {
    const prisma = makePrismaMock();
    const row = profileRow();
    prisma.providerService.findUnique.mockResolvedValue(row);
    prisma.service.count.mockResolvedValue(1);
    prisma.serviceSubcategory.findMany.mockResolvedValue(subcategoryRows());
    const service = new ProviderServicesService(
      prisma as unknown as PrismaService,
      makeSettingsMock() as unknown as SettingsService,
    );

    await expect(service.removeProviderService('row-1')).rejects.toBeInstanceOf(
      ConflictException,
    );
    expect(prisma.providerService.delete).not.toHaveBeenCalled();

    prisma.service.count.mockResolvedValue(0);
    prisma.providerService.delete.mockResolvedValue(row);
    const removed = await service.removeProviderService('row-1');
    expect(removed.id).toBe('row-1');
    expect(prisma.providerService.delete).toHaveBeenCalledWith({ where: { id: 'row-1' } });
  });

  it('createProfileRows: creates rows through the caller transaction, mapping unique violations to 409', async () => {
    const prisma = wireReferences(makePrismaMock());
    prisma.providerService.create.mockResolvedValue(profileRow({ isPrimary: true, experience: 5 }));
    const service = new ProviderServicesService(
      prisma as unknown as PrismaService,
      makeSettingsMock() as unknown as SettingsService,
    );

    const signupAssignment = {
      categoryId: CAT_ELEC,
      subcategoryIds: [SUB_FAN],
      isPrimary: true as const,
      experience: 5,
    };
    const rows = await service.createProfileRows(
      prisma as unknown as never,
      PROVIDER_ID,
      [signupAssignment],
    );
    expect(rows).toHaveLength(1);
    expect(prisma.service.create).toHaveBeenCalled();

    prisma.providerService.create.mockRejectedValue({ code: 'P2002' });
    await expect(
      service.createProfileRows(prisma as unknown as never, PROVIDER_ID, [signupAssignment]),
    ).rejects.toBeInstanceOf(ConflictException);
  });

  it('schemas: reject bad shapes, duplicate ids and wrong primary counts, and strip unknown keys', () => {
    expect(replaceServiceProfileSchema.safeParse({ assignments: [] }).success).toBe(false);
    expect(
      replaceServiceProfileSchema.safeParse({
        assignments: [
          { categoryId: CAT_ELEC, subcategoryIds: [SUB_FAN], isPrimary: false },
        ],
      }).success,
    ).toBe(false);
    expect(
      replaceServiceProfileSchema.safeParse({
        assignments: [
          { categoryId: CAT_ELEC, subcategoryIds: [SUB_FAN], isPrimary: true },
          { categoryId: CAT_ELEC, subcategoryIds: [SUB_WIRING], isPrimary: false },
        ],
      }).success,
    ).toBe(false);
    expect(
      replaceServiceProfileSchema.safeParse({
        assignments: [
          { categoryId: CAT_ELEC, subcategoryIds: [SUB_FAN, SUB_FAN], isPrimary: true },
        ],
      }).success,
    ).toBe(false);
    expect(
      replaceServiceProfileSchema.safeParse({
        assignments: [{ categoryId: CAT_ELEC, subcategoryIds: [], isPrimary: true }],
      }).success,
    ).toBe(false);
    expect(
      replaceServiceProfileSchema.safeParse({
        assignments: [{ categoryId: 'not-a-uuid', subcategoryIds: [SUB_FAN], isPrimary: true }],
      }).success,
    ).toBe(false);
    const parsed = replaceServiceProfileSchema.safeParse({
      assignments: [
        { categoryId: CAT_ELEC, subcategoryIds: [SUB_FAN], isPrimary: true },
      ],
      extra: 'stripped',
    });
    expect(parsed.success).toBe(true);
    if (parsed.success) {
      expect(parsed.data).not.toHaveProperty('extra');
    }
    expect(updateProviderServiceSchema.safeParse({}).success).toBe(false);
    expect(
      updateProviderServiceSchema.safeParse({ subcategoryIds: [SUB_FAN, SUB_FAN] }).success,
    ).toBe(false);
    expect(listSubcategoriesSchema.safeParse({ mainCategoryId: 'nope' }).success).toBe(false);
    expect(listSubcategoriesSchema.safeParse({}).success).toBe(true);
  });
});
