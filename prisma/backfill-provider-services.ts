// Backfills provider_services rows for services created before
// service profiles existed. Run AFTER the migration that
// creates provider_services / service_subcategories and the
// services.provider_service_id column has been applied, and
// after verifying the migration:
//
//   pnpm db:backfill-provider-services
//
// (or: npx tsx prisma/backfill-provider-services.ts)
//
// For each existing services row, in creation order: if the
// service is already linked, it is skipped. Otherwise one
// provider_services row is created per distinct
// (providerId, categoryId) — two services in one category
// share the row — with subcategoryIds [] and isPrimary true
// only for the provider's first-created service row (a
// provider that already has any profile row keeps its existing
// primary: a newly created row for another category is
// secondary). The service is then linked to that row.
//
// Idempotent: run it twice and the second run changes nothing
// (every service is already linked, every profile row already
// exists). Subcategory data cannot be recovered — backfilled
// rows hold [] — and the primary assignment is a documented
// default the provider can change in the UI. Nothing is
// deleted; no services row is ever removed or reset.

import { PrismaClient } from '@prisma/client';

// The backfill runs outside Nest, so load .env by hand.
try {
  process.loadEnvFile();
} catch {
  // No .env file: DATABASE_URL is expected in the environment instead.
}

const prisma = new PrismaClient();

async function main(): Promise<void> {
  const services = await prisma.service.findMany({ orderBy: { createdAt: 'asc' } });
  let linked = 0;
  let skipped = 0;
  let rowsCreated = 0;
  for (const service of services) {
    if (service.providerServiceId) {
      skipped += 1;
      continue;
    }
    const existing = await prisma.providerService.findUnique({
      where: {
        providerId_categoryId: { providerId: service.providerId, categoryId: service.categoryId },
      },
    });
    let profile = existing;
    if (!profile) {
      const hasAnyProfile = await prisma.providerService.findFirst({
        where: { providerId: service.providerId },
        select: { id: true },
      });
      profile = await prisma.providerService.create({
        data: {
          providerId: service.providerId,
          categoryId: service.categoryId,
          subcategoryIds: [],
          // True only when this provider has no profile row at
          // all yet: the first-created service row's row is
          // the primary, every later one is secondary.
          isPrimary: !hasAnyProfile,
        },
      });
      rowsCreated += 1;
    }
    await prisma.service.update({
      where: { id: service.id },
      data: { providerServiceId: profile.id },
    });
    linked += 1;
  }
  console.log(
    `Backfill done: ${services.length} services checked, ${linked} linked, ${rowsCreated} provider_services rows created, ${skipped} already linked.`,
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
