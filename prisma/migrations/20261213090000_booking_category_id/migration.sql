-- Add an optional requested category to bookings, so a seeker can
-- request a provider's secondary category (see provider_services)
-- while the booking still references the single bookable service
-- row. Nullable: existing bookings have no requested category,
-- and no backfill is directed. The value is validated against the
-- provider's provider_services assignments at write time in
-- BookingsService; there is deliberately no foreign key, so
-- category changes never cascade into bookings.
-- UNAPPLIED: do not treat this migration as run. It must be
-- applied (prisma migrate deploy, or the owner's migration run)
-- before a build carrying the Booking.categoryId field serves
-- traffic; the database must never be reset.

ALTER TABLE "bookings" ADD COLUMN IF NOT EXISTS "category_id" UUID;
