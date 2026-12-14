-- Drop the service-area catalog and the price-unit enum: location
-- is now the saved coordinates + location_name, and prices carry
-- no per-visit/per-hour/fixed unit. Constraints and the index go
-- first so the columns, table and type can drop cleanly.
ALTER TABLE "providers" DROP CONSTRAINT IF EXISTS "providers_service_area_id_fkey";
ALTER TABLE "services" DROP CONSTRAINT IF EXISTS "services_service_area_id_fkey";
DROP INDEX IF EXISTS "providers_service_area_id_idx";

ALTER TABLE "providers" DROP COLUMN IF EXISTS "service_area_id";
ALTER TABLE "services" DROP COLUMN IF EXISTS "service_area_id";
ALTER TABLE "providers" DROP COLUMN IF EXISTS "price_unit";
ALTER TABLE "services" DROP COLUMN IF EXISTS "price_unit";

DROP TABLE IF EXISTS "service_areas";
DROP TYPE IF EXISTS "PriceUnit";
