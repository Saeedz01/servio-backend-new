-- CreateTable
CREATE TABLE "service_subcategories" (
    "id" UUID NOT NULL,
    "main_category_id" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "service_subcategories_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "service_subcategories_main_category_id_name_key" ON "service_subcategories"("main_category_id", "name");

-- CreateTable
CREATE TABLE "provider_services" (
    "id" UUID NOT NULL,
    "provider_id" UUID NOT NULL,
    "category_id" UUID NOT NULL,
    "subcategory_ids" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
    "is_primary" BOOLEAN NOT NULL DEFAULT false,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "provider_services_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "provider_services_provider_id_category_id_key" ON "provider_services"("provider_id", "category_id");

-- CreateIndex
CREATE INDEX "provider_services_category_id_idx" ON "provider_services"("category_id");

-- Partial unique index: at most one primary profile row per
-- provider. Prisma cannot declare partial indexes, so this
-- lives only here (see the ProviderService model comment in
-- schema.prisma). It is not deferrable: writes demote existing
-- primaries before promoting the new one, in one transaction.
CREATE UNIQUE INDEX "provider_services_one_primary_per_provider_idx" ON "provider_services"("provider_id") WHERE "is_primary";

-- AlterTable
ALTER TABLE "platform_settings" ADD COLUMN "max_primary_subcategories" INTEGER NOT NULL DEFAULT 10;
ALTER TABLE "platform_settings" ADD COLUMN "max_secondary_subcategories" INTEGER NOT NULL DEFAULT 5;

-- AlterTable
ALTER TABLE "services" ADD COLUMN "provider_service_id" UUID;

-- CreateIndex
CREATE INDEX "services_provider_service_id_idx" ON "services"("provider_service_id");

-- AddForeignKey
ALTER TABLE "service_subcategories" ADD CONSTRAINT "service_subcategories_main_category_id_fkey" FOREIGN KEY ("main_category_id") REFERENCES "service_categories"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "provider_services" ADD CONSTRAINT "provider_services_provider_id_fkey" FOREIGN KEY ("provider_id") REFERENCES "providers"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "provider_services" ADD CONSTRAINT "provider_services_category_id_fkey" FOREIGN KEY ("category_id") REFERENCES "service_categories"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "services" ADD CONSTRAINT "services_provider_service_id_fkey" FOREIGN KEY ("provider_service_id") REFERENCES "provider_services"("id") ON DELETE SET NULL ON UPDATE CASCADE;
