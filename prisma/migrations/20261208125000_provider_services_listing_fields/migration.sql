-- Listing details (ex-Services wizard) live on provider_services.
ALTER TABLE "provider_services" ADD COLUMN IF NOT EXISTS "description" TEXT NOT NULL DEFAULT '';
ALTER TABLE "provider_services" ADD COLUMN IF NOT EXISTS "image_url" TEXT NOT NULL DEFAULT '';
ALTER TABLE "provider_services" ADD COLUMN IF NOT EXISTS "photos" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[];
ALTER TABLE "provider_services" ADD COLUMN IF NOT EXISTS "address" TEXT NOT NULL DEFAULT '';
ALTER TABLE "provider_services" ADD COLUMN IF NOT EXISTS "lat" DOUBLE PRECISION NOT NULL DEFAULT 0;
ALTER TABLE "provider_services" ADD COLUMN IF NOT EXISTS "lng" DOUBLE PRECISION NOT NULL DEFAULT 0;
ALTER TABLE "provider_services" ADD COLUMN IF NOT EXISTS "service_area_id" UUID;
ALTER TABLE "provider_services" ADD COLUMN IF NOT EXISTS "visit_charges" DOUBLE PRECISION NOT NULL DEFAULT 0;
ALTER TABLE "provider_services" ADD COLUMN IF NOT EXISTS "price_amount" DOUBLE PRECISION NOT NULL DEFAULT 0;
ALTER TABLE "provider_services" ADD COLUMN IF NOT EXISTS "price_unit" "PriceUnit" NOT NULL DEFAULT 'PER_VISIT';
ALTER TABLE "provider_services" ADD COLUMN IF NOT EXISTS "availability" JSONB NOT NULL DEFAULT '{}';

-- Backfill from linked services rows when present.
UPDATE "provider_services" AS ps
SET
  "description" = COALESCE(NULLIF(ps."description", ''), s."description", ''),
  "image_url" = COALESCE(NULLIF(ps."image_url", ''), s."image_url", ''),
  "address" = COALESCE(NULLIF(ps."address", ''), s."address", ''),
  "lat" = CASE WHEN ps."lat" = 0 THEN s."lat" ELSE ps."lat" END,
  "lng" = CASE WHEN ps."lng" = 0 THEN s."lng" ELSE ps."lng" END,
  "service_area_id" = COALESCE(ps."service_area_id", s."service_area_id"),
  "experience" = CASE WHEN ps."experience" = 0 THEN s."experience" ELSE ps."experience" END,
  "visit_charges" = CASE WHEN ps."visit_charges" = 0 THEN s."visit_charges" ELSE ps."visit_charges" END,
  "price_amount" = CASE WHEN ps."price_amount" = 0 THEN s."price_amount" ELSE ps."price_amount" END,
  "price_unit" = s."price_unit",
  "availability" = CASE
    WHEN ps."availability" IS NULL OR ps."availability" = '{}'::jsonb THEN s."availability"
    ELSE ps."availability"
  END
FROM "services" AS s
WHERE s."provider_service_id" = ps."id";

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'provider_services_service_area_id_fkey'
  ) THEN
    ALTER TABLE "provider_services"
      ADD CONSTRAINT "provider_services_service_area_id_fkey"
      FOREIGN KEY ("service_area_id") REFERENCES "service_areas"("id")
      ON DELETE RESTRICT ON UPDATE CASCADE;
  END IF;
END $$;

CREATE INDEX IF NOT EXISTS "provider_services_service_area_id_idx"
  ON "provider_services"("service_area_id");
