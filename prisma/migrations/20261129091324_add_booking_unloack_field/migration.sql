-- DropIndex
DROP INDEX "bookings_seeker_id_idx";

-- DropIndex
DROP INDEX "bookings_service_id_idx";

-- AlterTable
ALTER TABLE "bookings" ALTER COLUMN "id" DROP DEFAULT,
ALTER COLUMN "updated_at" DROP DEFAULT;

-- AlterTable
ALTER TABLE "provider_token_wallet" ALTER COLUMN "id" DROP DEFAULT,
ALTER COLUMN "updated_at" DROP DEFAULT;
