-- Reverse-geocoded readable location name, saved alongside the
-- primary lat/lng coordinates. Empty string means "not resolved
-- yet" (existing rows, and rows created before a name is sent).
ALTER TABLE "providers" ADD COLUMN "location_name" TEXT NOT NULL DEFAULT '';
ALTER TABLE "services" ADD COLUMN "location_name" TEXT NOT NULL DEFAULT '';
ALTER TABLE "bookings" ADD COLUMN "location_name" TEXT NOT NULL DEFAULT '';
ALTER TABLE "jobs" ADD COLUMN "location_name" TEXT NOT NULL DEFAULT '';
