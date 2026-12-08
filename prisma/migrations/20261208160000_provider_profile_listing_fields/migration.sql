-- Move listing fields from provider_services → providers.
-- description → about; price_amount → price_min/price_max; drop image_url.

ALTER TABLE "providers" ADD COLUMN IF NOT EXISTS "about" TEXT NOT NULL DEFAULT '';
ALTER TABLE "providers" ADD COLUMN IF NOT EXISTS "photos" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[];
ALTER TABLE "providers" ADD COLUMN IF NOT EXISTS "address" TEXT NOT NULL DEFAULT '';
ALTER TABLE "providers" ADD COLUMN IF NOT EXISTS "lat" DOUBLE PRECISION NOT NULL DEFAULT 0;
ALTER TABLE "providers" ADD COLUMN IF NOT EXISTS "lng" DOUBLE PRECISION NOT NULL DEFAULT 0;
ALTER TABLE "providers" ADD COLUMN IF NOT EXISTS "service_area_id" UUID;
ALTER TABLE "providers" ADD COLUMN IF NOT EXISTS "visit_charges" DOUBLE PRECISION NOT NULL DEFAULT 0;
ALTER TABLE "providers" ADD COLUMN IF NOT EXISTS "price_min" DOUBLE PRECISION NOT NULL DEFAULT 0;
ALTER TABLE "providers" ADD COLUMN IF NOT EXISTS "price_max" DOUBLE PRECISION NOT NULL DEFAULT 0;
ALTER TABLE "providers" ADD COLUMN IF NOT EXISTS "price_unit" "PriceUnit" NOT NULL DEFAULT 'PER_VISIT';
ALTER TABLE "providers" ADD COLUMN IF NOT EXISTS "availability" JSONB NOT NULL DEFAULT '{}';

-- Backfill from primary provider_services rows (or any linked row).
UPDATE "providers" AS p
SET
  "about" = COALESCE(NULLIF(p."about", ''), ps."description", ''),
  "photos" = CASE WHEN cardinality(p."photos") > 0 THEN p."photos" ELSE COALESCE(ps."photos", ARRAY[]::TEXT[]) END,
  "address" = COALESCE(NULLIF(p."address", ''), ps."address", ''),
  "lat" = CASE WHEN p."lat" = 0 THEN COALESCE(ps."lat", 0) ELSE p."lat" END,
  "lng" = CASE WHEN p."lng" = 0 THEN COALESCE(ps."lng", 0) ELSE p."lng" END,
  "service_area_id" = COALESCE(p."service_area_id", ps."service_area_id"),
  "visit_charges" = CASE WHEN p."visit_charges" = 0 THEN COALESCE(ps."visit_charges", 0) ELSE p."visit_charges" END,
  "price_min" = CASE WHEN p."price_min" = 0 THEN COALESCE(ps."price_amount", 0) ELSE p."price_min" END,
  "price_max" = CASE WHEN p."price_max" = 0 THEN COALESCE(ps."price_amount", 0) ELSE p."price_max" END,
  "price_unit" = COALESCE(ps."price_unit", p."price_unit"),
  "availability" = CASE
    WHEN p."availability" IS NULL OR p."availability" = '{}'::jsonb THEN COALESCE(ps."availability", '{}'::jsonb)
    ELSE p."availability"
  END
FROM "provider_services" AS ps
WHERE ps."provider_id" = p."id" AND ps."is_primary" = true;

CREATE INDEX IF NOT EXISTS "providers_service_area_id_idx" ON "providers"("service_area_id");

ALTER TABLE "providers" DROP CONSTRAINT IF EXISTS "providers_service_area_id_fkey";
ALTER TABLE "providers"
  ADD CONSTRAINT "providers_service_area_id_fkey"
  FOREIGN KEY ("service_area_id") REFERENCES "service_areas"("id")
  ON DELETE RESTRICT ON UPDATE CASCADE;

-- Drop moved columns from provider_services (including image_url).
ALTER TABLE "provider_services" DROP CONSTRAINT IF EXISTS "provider_services_service_area_id_fkey";
DROP INDEX IF EXISTS "provider_services_service_area_id_idx";

ALTER TABLE "provider_services" DROP COLUMN IF EXISTS "description";
ALTER TABLE "provider_services" DROP COLUMN IF EXISTS "image_url";
ALTER TABLE "provider_services" DROP COLUMN IF EXISTS "photos";
ALTER TABLE "provider_services" DROP COLUMN IF EXISTS "address";
ALTER TABLE "provider_services" DROP COLUMN IF EXISTS "lat";
ALTER TABLE "provider_services" DROP COLUMN IF EXISTS "lng";
ALTER TABLE "provider_services" DROP COLUMN IF EXISTS "service_area_id";
ALTER TABLE "provider_services" DROP COLUMN IF EXISTS "visit_charges";
ALTER TABLE "provider_services" DROP COLUMN IF EXISTS "price_amount";
ALTER TABLE "provider_services" DROP COLUMN IF EXISTS "price_unit";
ALTER TABLE "provider_services" DROP COLUMN IF EXISTS "availability";
