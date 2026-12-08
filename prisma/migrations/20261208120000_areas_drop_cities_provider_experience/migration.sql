-- Canonical localities live on service_areas only. Carry name_roman
-- over from the duplicate service_cities catalog, then drop cities.
ALTER TABLE "service_areas" ADD COLUMN IF NOT EXISTS "name_roman" TEXT NOT NULL DEFAULT '';

UPDATE "service_areas" AS a
SET "name_roman" = c."name_roman"
FROM "service_cities" AS c
WHERE c.slug = a.slug
  AND (a."name_roman" IS NULL OR a."name_roman" = '');

UPDATE "service_areas"
SET "name_roman" = "name"
WHERE "name_roman" IS NULL OR "name_roman" = '';

DROP TABLE IF EXISTS "service_cities";

-- Experience on each provider_services category assignment.
ALTER TABLE "provider_services" ADD COLUMN IF NOT EXISTS "experience" DOUBLE PRECISION NOT NULL DEFAULT 0;
