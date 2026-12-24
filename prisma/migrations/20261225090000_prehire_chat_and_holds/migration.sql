-- CreateEnum
CREATE TYPE "MessageKind" AS ENUM ('TEXT', 'VOICE');

-- CreateEnum
CREATE TYPE "ContactViolationAction" AS ENUM ('WARNED', 'PAUSED', 'BLOCKED');

-- AlterEnum
-- This migration adds more than one value to an enum.
-- With PostgreSQL versions 11 and earlier, this is not possible
-- in a single migration. This can be worked around by creating
-- multiple migrations, each migration adding only one value to
-- the enum.


ALTER TYPE "CoinTxType" ADD VALUE 'BID_HOLD';
ALTER TYPE "CoinTxType" ADD VALUE 'HIRE_FEE';
ALTER TYPE "CoinTxType" ADD VALUE 'HOLD_RELEASE';

-- DropIndex
DROP INDEX "conversations_job_id_key";

-- AlterTable
ALTER TABLE "bids" ADD COLUMN     "fee_charged_at" TIMESTAMP(3);

-- AlterTable
ALTER TABLE "conversations" ADD COLUMN     "bid_id" UUID;

-- AlterTable
ALTER TABLE "jobs" ADD COLUMN     "offers_seen_at" TIMESTAMP(3);

-- AlterTable
ALTER TABLE "messages" ADD COLUMN     "audio_seconds" INTEGER,
ADD COLUMN     "kind" "MessageKind" NOT NULL DEFAULT 'TEXT';

-- AlterTable
ALTER TABLE "users" ADD COLUMN     "chat_paused_until" TIMESTAMP(3);

-- CreateTable
CREATE TABLE "voice_clips" (
    "id" UUID NOT NULL,
    "message_id" UUID NOT NULL,
    "mime_type" TEXT NOT NULL,
    "data" BYTEA NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "voice_clips_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "contact_violations" (
    "id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "conversation_id" UUID,
    "context" TEXT NOT NULL,
    "excerpt" TEXT NOT NULL,
    "action" "ContactViolationAction" NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "contact_violations_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "voice_clips_message_id_key" ON "voice_clips"("message_id");

-- CreateIndex
CREATE INDEX "contact_violations_user_id_created_at_idx" ON "contact_violations"("user_id", "created_at");

-- CreateIndex
CREATE INDEX "contact_violations_created_at_idx" ON "contact_violations"("created_at");

-- CreateIndex
CREATE UNIQUE INDEX "conversations_bid_id_key" ON "conversations"("bid_id");

-- CreateIndex
CREATE INDEX "conversations_job_id_idx" ON "conversations"("job_id");

-- AddForeignKey
ALTER TABLE "conversations" ADD CONSTRAINT "conversations_bid_id_fkey" FOREIGN KEY ("bid_id") REFERENCES "bids"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "voice_clips" ADD CONSTRAINT "voice_clips_message_id_fkey" FOREIGN KEY ("message_id") REFERENCES "messages"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "contact_violations" ADD CONSTRAINT "contact_violations_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;


-- Existing job chats belong to the hired offer.
UPDATE "conversations" c
   SET "bid_id" = b."id"
  FROM "bids" b
 WHERE c."job_id" = b."job_id"
   AND c."provider_id" = b."provider_id"
   AND c."booking_id" IS NULL
   AND c."bid_id" IS NULL
   AND b."status" = 'ACCEPTED';
