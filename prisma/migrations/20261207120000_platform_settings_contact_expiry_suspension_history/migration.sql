-- CreateEnum
CREATE TYPE "SuspensionHistoryAction" AS ENUM ('APPLIED', 'EXPIRED', 'REMOVED_EARLY');

-- CreateTable
CREATE TABLE "platform_settings" (
    "id" UUID NOT NULL,
    "key" TEXT NOT NULL DEFAULT 'platform',
    "suspension_duration_days" INTEGER NOT NULL,
    "contact_visibility_days" INTEGER NOT NULL,
    "updated_by" UUID,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "platform_settings_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "suspension_history" (
    "id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "action" "SuspensionHistoryAction" NOT NULL,
    "reason" TEXT NOT NULL,
    "duration_days" INTEGER,
    "approved_strikes" INTEGER,
    "suspended_until" TIMESTAMP(3),
    "admin_id" UUID,
    "removed_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "suspension_history_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "platform_settings_key_key" ON "platform_settings"("key");

-- CreateIndex
CREATE INDEX "suspension_history_user_id_created_at_idx" ON "suspension_history"("user_id", "created_at");

-- AlterTable
ALTER TABLE "bookings" ADD COLUMN "contact_expires_at" TIMESTAMP(3);

-- AlterTable
ALTER TABLE "contact_reveals" ADD COLUMN "expires_at" TIMESTAMP(3);

-- CreateIndex
CREATE INDEX "contact_reveals_expires_at_idx" ON "contact_reveals"("expires_at");

-- AddForeignKey
ALTER TABLE "suspension_history" ADD CONSTRAINT "suspension_history_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;
