// Seeds the database with roles, areas, categories and three demo
// users (admin, provider, seeker) plus a provider_services profile
// (up to 3 categories) and one bookable services row for the primary
// category — matching signup + dashboard details (no specialty /
// custom title / radius beyond defaults).
// Safe to run more than once: every record is upserted by its unique
// field, so re-running it changes nothing.
//
// Run with: pnpm db:seed
// Demo passwords (demo only, never use in production): Admin123!,
// Provider123!, Seeker123!

import { PrismaClient } from '@prisma/client';
import * as bcrypt from 'bcryptjs';

// The seed runs outside Nest, so load .env by hand.
try {
  process.loadEnvFile();
} catch {
  // No .env file: DATABASE_URL is expected in the environment instead.
}

const prisma = new PrismaClient();

const AREAS = [
  { name: 'Depalpur', nameRoman: 'Depalpur', slug: 'depalpur' },
  { name: 'Haveli Lakha', nameRoman: 'Haveli Lakha', slug: 'haveli-lakha' },
  { name: 'Hujra Shah Muqeem', nameRoman: 'Hujra Shah Muqeem', slug: 'hujra-shah-muqeem' },
  { name: 'Basirpur', nameRoman: 'Basirpur', slug: 'basirpur' },
  { name: 'Okara City', nameRoman: 'Okara City', slug: 'okara-city' },
  { name: 'Okara Cantt', nameRoman: 'Okara Cantt', slug: 'okara-cantt' },
  { name: 'Other', nameRoman: 'Other', slug: 'other' },
];

const CATEGORIES = [
  {
    name: 'Plumber',
    nameRoman: 'Plumber',
    slug: 'plumber',
    description: 'Tap repair, pipe fitting, leakage fixing and bathroom fitting.',
  },
  {
    name: 'Electrician',
    nameRoman: 'Bijli Wala',
    slug: 'electrician',
    description: 'Fan, wiring, switch board, UPS and lighting work.',
  },
  {
    name: 'AC Technician',
    nameRoman: 'AC Wala',
    slug: 'ac-technician',
    description: 'AC service, gas refill, installation and repair.',
  },
  {
    name: 'Carpenter',
    nameRoman: 'Barhai',
    slug: 'carpenter',
    description: 'Door, almari, furniture repair and woodwork.',
  },
  {
    name: 'Painter',
    nameRoman: 'Painter',
    slug: 'painter',
    description: 'Wall painting, whitewash, texture and polish work.',
  },
  {
    name: 'Geyser/Appliance Repair',
    nameRoman: 'Geyser / Appliance',
    slug: 'geyser-appliance-repair',
    description: 'Geyser, washing machine, fridge and other appliance repair.',
  },
  {
    name: 'Mobile Repair',
    nameRoman: 'Mobile Repair',
    slug: 'mobile-repair',
    description: 'Mobile screen, battery, charging port and software issues.',
  },
  {
    name: 'Computer/Laptop Repair',
    nameRoman: 'Computer / Laptop',
    slug: 'computer-laptop-repair',
    description: 'Laptop and computer repair, Windows installation and parts.',
  },
  {
    name: 'CCTV Installation',
    nameRoman: 'CCTV Lagwana',
    slug: 'cctv-installation',
    description: 'CCTV camera installation, DVR setup and maintenance.',
  },
  {
    name: 'Handyman/General Labour',
    nameRoman: 'Har Kaam Wala',
    slug: 'handyman',
    description: 'General home repair, fitting and everyday labour work.',
  },
];

const USERS = [
  { name: 'Admin', phone: '0300-9999999', password: 'Admin123!', role: 'admin' },
  { name: 'Rafiq Ahmed', phone: '0300-2222222', password: 'Provider123!', role: 'provider' },
  { name: 'Ayesha', phone: '0300-1111111', password: 'Seeker123!', role: 'seeker' },
];

async function main(): Promise<void> {
  // Roles
  const roles: Record<string, string> = {};
  for (const roleName of ['admin', 'provider', 'seeker']) {
    const role = await prisma.role.upsert({
      where: { role: roleName },
      update: {},
      create: { role: roleName },
    });
    roles[roleName] = role.id;
  }

  // Service areas (canonical localities — also used as the city filter).
  const areas: Record<string, string> = {};
  for (const area of AREAS) {
    const row = await prisma.serviceArea.upsert({
      where: { slug: area.slug },
      update: { name: area.name, nameRoman: area.nameRoman },
      create: { ...area, isActive: true },
    });
    areas[area.slug] = row.id;
  }

  // Service categories
  const categories: Record<string, string> = {};
  for (const category of CATEGORIES) {
    const row = await prisma.serviceCategory.upsert({
      where: { slug: category.slug },
      update: { ...category, isActive: true },
      create: { ...category, isActive: true },
    });
    categories[category.slug] = row.id;
  }

  // Service subcategories: the fixed list per main category,
  // keyed by the composite unique (mainCategoryId, name), so
  // re-running the seed changes nothing. Names are exactly as
  // specified; no new main categories are invented here.
  const SUBCATEGORIES: Record<string, string[]> = {
    plumber: ['Tap Repair', 'Pipe Fitting', 'Leakage Fixing', 'Bathroom Fitting', 'Drain Cleaning'],
    electrician: [
      'Fan Installation & Repair',
      'Wiring',
      'Switch Board',
      'UPS Installation & Repair',
      'Lighting Work',
    ],
    'ac-technician': ['AC Service', 'Gas Refill', 'AC Installation', 'AC Repair'],
    carpenter: ['Door Work', 'Almari / Wardrobe', 'Furniture Repair', 'Woodwork'],
    painter: ['Wall Painting', 'Whitewash', 'Texture Work', 'Polish Work'],
    'geyser-appliance-repair': [
      'Geyser Repair',
      'Washing Machine Repair',
      'Fridge Repair',
      'Other Appliance Repair',
    ],
    'mobile-repair': [
      'Screen Replacement',
      'Battery Replacement',
      'Charging Port Repair',
      'Software Issues',
    ],
    'computer-laptop-repair': [
      'Laptop Repair',
      'Computer Repair',
      'Windows Installation',
      'Parts Replacement',
    ],
    'cctv-installation': ['CCTV Camera Installation', 'DVR Setup', 'CCTV Maintenance'],
    handyman: ['General Home Repair', 'Fitting & Fixing', 'Everyday Labour Work'],
  };
  let subcategoryCount = 0;
  for (const [slug, names] of Object.entries(SUBCATEGORIES)) {
    for (const name of names) {
      await prisma.serviceSubcategory.upsert({
        where: { mainCategoryId_name: { mainCategoryId: categories[slug], name } },
        update: {},
        create: { mainCategoryId: categories[slug], name },
      });
      subcategoryCount += 1;
    }
  }

  // Demo users. A provider row is created for the provider user.
  let providerId = '';
  for (const seedUser of USERS) {
    const password = await bcrypt.hash(seedUser.password, 10);
    const user = await prisma.user.upsert({
      where: { phone: seedUser.phone },
      update: { name: seedUser.name, password, roleId: roles[seedUser.role] },
      create: {
        name: seedUser.name,
        phone: seedUser.phone,
        password,
        roleId: roles[seedUser.role],
      },
    });
    if (seedUser.role === 'provider') {
      const provider = await prisma.provider.upsert({
        where: { userId: user.id },
        update: {},
        create: { userId: user.id, profilePic: '' },
      });
      providerId = provider.id;
      await prisma.providerTokenWallet.upsert({
        where: { providerId: provider.id },
        update: {},
        create: { providerId: provider.id, balance: 40 },
      });
    }
  }

  // Demo provider service profile (signup shape): up to 3 categories,
  // subcategoryIds as an array per row, experience on each row.
  const electricianSubs = await prisma.serviceSubcategory.findMany({
    where: { mainCategoryId: categories.electrician },
    orderBy: { name: 'asc' },
  });
  const handymanSubs = await prisma.serviceSubcategory.findMany({
    where: { mainCategoryId: categories.handyman },
    orderBy: { name: 'asc' },
  });
  const availability = { days: ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'], hours: '9am-6pm' };
  // Listing fields live on providers (about, address, price range, …).
  await prisma.provider.update({
    where: { id: providerId },
    data: {
      about: 'Fan, wiring, UPS aur switch board ka kaam.',
      address: 'Depalpur main bazaar',
      lat: 30.66,
      lng: 73.65,
      serviceAreaId: areas.depalpur,
      visitCharges: 200,
      priceMin: 1000,
      priceMax: 3000,
      priceUnit: 'PER_VISIT',
      availability,
      photos: [],
    },
  });
  const electricianProfile = await prisma.providerService.upsert({
    where: {
      providerId_categoryId: {
        providerId,
        categoryId: categories.electrician,
      },
    },
    update: {
      subcategoryIds: electricianSubs.map((s) => s.id),
      isPrimary: true,
      experience: 8,
    },
    create: {
      providerId,
      categoryId: categories.electrician,
      subcategoryIds: electricianSubs.map((s) => s.id),
      isPrimary: true,
      experience: 8,
    },
  });
  await prisma.providerService.upsert({
    where: {
      providerId_categoryId: {
        providerId,
        categoryId: categories.handyman,
      },
    },
    update: {
      subcategoryIds: handymanSubs.map((s) => s.id),
      isPrimary: false,
      experience: 5,
    },
    create: {
      providerId,
      categoryId: categories.handyman,
      subcategoryIds: handymanSubs.map((s) => s.id),
      isPrimary: false,
      experience: 5,
    },
  });

  // One bookable service for the primary category (synced from
  // providers listing + primary assignment).
  const primaryCategory = await prisma.serviceCategory.findUniqueOrThrow({
    where: { id: categories.electrician },
  });
  const existingPrimary = await prisma.service.findFirst({
    where: { providerId, categoryId: categories.electrician },
  });
  const serviceData = {
    title: primaryCategory.name,
    description: 'Fan, wiring, UPS aur switch board ka kaam.',
    address: 'Depalpur main bazaar',
    lat: 30.66,
    lng: 73.65,
    radiusKm: 10,
    priceAmount: 1000,
    priceUnit: 'PER_VISIT' as const,
    availability,
    status: 'ACTIVE' as const,
    serviceAreaId: areas.depalpur,
    experience: 8,
    visitCharges: 200,
    specialty: [] as string[],
    providerServiceId: electricianProfile.id,
    imageUrl: '',
  };
  if (existingPrimary) {
    await prisma.service.update({
      where: { id: existingPrimary.id },
      data: serviceData,
    });
  } else {
    await prisma.service.create({
      data: {
        providerId,
        categoryId: categories.electrician,
        ...serviceData,
      },
    });
  }
  // Drop legacy extra services so the demo matches the 1-service rule.
  await prisma.service.deleteMany({
    where: {
      providerId,
      NOT: { categoryId: categories.electrician },
    },
  });

  // Platform settings: one row, keyed "platform". update is
  // empty on purpose — an admin-changed value must survive a
  // re-seed, so re-running the seed never overwrites it. Only a
  // missing row is created, with the documented defaults
  // (7-day suspensions, 30-day contact visibility, at most 10
  // subcategories for the primary category and 5 for each
  // secondary category).
  await prisma.platformSettings.upsert({
    where: { key: 'platform' },
    update: {},
    create: {
      key: 'platform',
      suspensionDurationDays: 7,
      contactVisibilityDays: 30,
      maxPrimarySubcategories: 10,
      maxSecondarySubcategories: 5,
    },
  });

  console.log(
    `Seed done: 3 roles, 7 areas, 10 categories, ${subcategoryCount} subcategories, 3 users, provider_services profile + 1 primary service, provider wallet, platform settings.`,
  );
}

await main()
  .catch((error: unknown) => {
    console.error(error);
    process.exit(1);
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
