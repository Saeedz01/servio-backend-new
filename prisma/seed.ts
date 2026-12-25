// Seeds the database with roles, categories and three demo
// users (admin, provider, seeker) plus a provider_services profile
// (up to 3 categories) and one bookable services row for the primary
// category — matching signup + dashboard details (no specialty /
// custom title / radius beyond defaults).
// Safe to run more than once: every record is upserted by its unique
// field, so re-running it changes nothing.
//
// Run with: pnpm db:seed
// Demo passwords (demo only, never use in production): Admin123!,
// Provider123! (all providers), Seeker123!

import { PrismaClient } from '@prisma/client';
import * as bcrypt from 'bcryptjs';

// The seed runs outside Nest, so load .env by hand.
try {
  process.loadEnvFile();
} catch {
  // No .env file: DATABASE_URL is expected in the environment instead.
}

const prisma = new PrismaClient();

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

// Phones are stored normalised (+923XXXXXXXXX); users type 0300-1111111.
const USERS = [
  { name: 'Admin', phone: '+923009999999', password: 'Admin123!', role: 'admin' },
  { name: 'Rafiq Ahmed', phone: '+923002222222', password: 'Provider123!', role: 'provider' },
  { name: 'Ayesha', phone: '+923001111111', password: 'Seeker123!', role: 'seeker' },
];

// Extra demo providers in Lahore so recommendations and bidding can be
// tried with more than one karigar. Same demo password as Rafiq.
const EXTRA_PROVIDERS = [
  {
    name: 'Bilal Hussain', phone: '+923003333333', slug: 'plumber', experience: 6,
    about: 'Nalka, pipe leakage aur bathroom fitting.', locationName: 'Gulberg III, Lahore',
    lat: 31.5167, lng: 74.3431, priceMin: 800, priceMax: 2500, visitCharges: 0,
  },
  {
    name: 'Usman Ali', phone: '+923004444444', slug: 'electrician', experience: 10,
    about: 'Wiring, DB board, UPS aur fan ka kaam.', locationName: 'Model Town, Lahore',
    lat: 31.4834, lng: 74.3256, priceMin: 1000, priceMax: 4000, visitCharges: 300,
  },
  {
    name: 'Kamran Shah', phone: '+923005555555', slug: 'ac-technician', experience: 7,
    about: 'AC service, gas refill, installation.', locationName: 'Johar Town, Lahore',
    lat: 31.4697, lng: 74.2728, priceMin: 2000, priceMax: 8000, visitCharges: 500,
  },
];

// Bigger jobs cost more to bid on when no budget is stated.
const CATEGORY_LEAD_FEES: Record<string, number> = {
  'ac-technician': 25,
  'cctv-installation': 25,
  'computer-laptop-repair': 15,
};

const WELCOME_COINS = 100;

// Opens a provider's wallet with the welcome bonus, recorded in the
// ledger, once. Re-running the seed leaves an existing wallet alone.
async function ensureWallet(providerId: string): Promise<void> {
  const existing = await prisma.providerTokenWallet.findUnique({ where: { providerId } });
  if (existing) return;
  await prisma.$transaction([
    prisma.providerTokenWallet.create({ data: { providerId, balance: WELCOME_COINS } }),
    prisma.coinTransaction.create({
      data: {
        providerId,
        type: 'WELCOME_BONUS',
        delta: WELCOME_COINS,
        balanceAfter: WELCOME_COINS,
        note: 'Welcome bonus',
      },
    }),
  ]);
}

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

  // Service categories
  const categories: Record<string, string> = {};
  for (const category of CATEGORIES) {
    const leadFeeCoins = CATEGORY_LEAD_FEES[category.slug] ?? null;
    const row = await prisma.serviceCategory.upsert({
      where: { slug: category.slug },
      update: { ...category, isActive: true, leadFeeCoins },
      create: { ...category, isActive: true, leadFeeCoins },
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
        phoneVerifiedAt: new Date(),
      },
    });
    if (seedUser.role === 'provider') {
      const provider = await prisma.provider.upsert({
        where: { userId: user.id },
        update: {},
        create: { userId: user.id, profilePic: '' },
      });
      providerId = provider.id;
      await ensureWallet(provider.id);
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
      locationName: 'Depalpur',
      visitCharges: 200,
      priceMin: 1000,
      priceMax: 3000,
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
    locationName: 'Depalpur',
    radiusKm: 10,
    priceAmount: 1000,
    availability,
    status: 'ACTIVE' as const,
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

  // Extra Lahore providers: user + provider listing + one primary
  // category with all its subcategories + one active service.
  const providerPassword = await bcrypt.hash('Provider123!', 10);
  for (const extra of EXTRA_PROVIDERS) {
    const user = await prisma.user.upsert({
      where: { phone: extra.phone },
      update: {},
      create: {
        name: extra.name,
        phone: extra.phone,
        password: providerPassword,
        roleId: roles.provider,
        phoneVerifiedAt: new Date(),
      },
    });
    const listing = {
      about: extra.about,
      address: extra.locationName,
      lat: extra.lat,
      lng: extra.lng,
      locationName: extra.locationName,
      visitCharges: extra.visitCharges,
      priceMin: extra.priceMin,
      priceMax: extra.priceMax,
      availability,
    };
    const provider = await prisma.provider.upsert({
      where: { userId: user.id },
      update: listing,
      create: { userId: user.id, profilePic: '', ...listing },
    });
    await ensureWallet(provider.id);
    const subs = await prisma.serviceSubcategory.findMany({
      where: { mainCategoryId: categories[extra.slug] },
    });
    const profileRow = await prisma.providerService.upsert({
      where: { providerId_categoryId: { providerId: provider.id, categoryId: categories[extra.slug] } },
      update: {},
      create: {
        providerId: provider.id,
        categoryId: categories[extra.slug],
        subcategoryIds: subs.map((s) => s.id),
        isPrimary: true,
        experience: extra.experience,
      },
    });
    const hasService = await prisma.service.findFirst({ where: { providerId: provider.id } });
    if (!hasService) {
      const category = await prisma.serviceCategory.findUniqueOrThrow({
        where: { id: categories[extra.slug] },
      });
      await prisma.service.create({
        data: {
          providerId: provider.id,
          categoryId: category.id,
          providerServiceId: profileRow.id,
          title: category.name,
          description: extra.about,
          address: extra.locationName,
          lat: extra.lat,
          lng: extra.lng,
          locationName: extra.locationName,
          radiusKm: 15,
          priceAmount: extra.priceMin,
          availability,
          status: 'ACTIVE',
          experience: extra.experience,
          visitCharges: extra.visitCharges,
          specialty: [],
          imageUrl: '',
        },
      });
    }
  }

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
      welcomeCoins: WELCOME_COINS,
    },
  });

  console.log(
    `Seed done: 3 roles, 10 categories, ${subcategoryCount} subcategories, ${USERS.length + EXTRA_PROVIDERS.length} users, provider profiles + services, wallets with welcome bonus, platform settings.`,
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
