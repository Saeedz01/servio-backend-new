-- CreateEnum
CREATE TYPE "JobUrgency" AS ENUM ('NOW', 'TODAY', 'THIS_WEEK', 'FLEXIBLE');

-- CreateEnum
CREATE TYPE "TimeSlot" AS ENUM ('MORNING', 'AFTERNOON', 'EVENING');

-- CreateEnum
CREATE TYPE "JobSource" AS ENUM ('TEXT', 'VOICE');

-- CreateEnum
CREATE TYPE "CoinTxType" AS ENUM ('WELCOME_BONUS', 'TOPUP', 'BID_FEE', 'LEAD_FEE', 'REFUND', 'ADMIN_ADJUSTMENT', 'OPENING_BALANCE');

-- CreateEnum
CREATE TYPE "TopUpStatus" AS ENUM ('PENDING', 'APPROVED', 'REJECTED');

-- CreateEnum
CREATE TYPE "PaymentMethod" AS ENUM ('JAZZCASH', 'EASYPAISA', 'BANK_TRANSFER');

-- CreateEnum
CREATE TYPE "OtpPurpose" AS ENUM ('SIGNUP', 'LOGIN', 'RESET');

-- AlterEnum
ALTER TYPE "JobStatus" ADD VALUE 'EXPIRED';

-- AlterTable
ALTER TABLE "bids" ADD COLUMN     "contact_shared_at" TIMESTAMP(3),
ADD COLUMN     "fee_coins" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN     "fee_refunded_at" TIMESTAMP(3);

-- AlterTable
ALTER TABLE "bookings" ADD COLUMN     "budget_max" INTEGER,
ADD COLUMN     "lead_fee_coins" INTEGER NOT NULL DEFAULT 0;

-- AlterTable
ALTER TABLE "jobs" ADD COLUMN     "budget_max" INTEGER,
ADD COLUMN     "budget_min" INTEGER,
ADD COLUMN     "expires_at" TIMESTAMP(3),
ADD COLUMN     "lead_fee_coins" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN     "original_text" TEXT NOT NULL DEFAULT '',
ADD COLUMN     "preferred_date" TIMESTAMP(3),
ADD COLUMN     "source" "JobSource" NOT NULL DEFAULT 'TEXT',
ADD COLUMN     "time_slot" "TimeSlot",
ADD COLUMN     "urgency" "JobUrgency" NOT NULL DEFAULT 'FLEXIBLE';

-- AlterTable
ALTER TABLE "platform_settings" ADD COLUMN     "coin_packs" JSONB NOT NULL DEFAULT '[{"id":"starter","coins":100,"bonusCoins":0,"pricePkr":299},{"id":"popular","coins":250,"bonusCoins":25,"pricePkr":699},{"id":"pro","coins":600,"bonusCoins":100,"pricePkr":1499}]',
ADD COLUMN     "job_expiry_days" INTEGER NOT NULL DEFAULT 7,
ADD COLUMN     "lead_fee_tiers" JSONB NOT NULL DEFAULT '[{"upToPkr":2000,"coins":10},{"upToPkr":5000,"coins":15},{"upToPkr":15000,"coins":25},{"upToPkr":null,"coins":40}]',
ADD COLUMN     "max_bids_per_job" INTEGER NOT NULL DEFAULT 5,
ADD COLUMN     "welcome_coins" INTEGER NOT NULL DEFAULT 100;

-- AlterTable
ALTER TABLE "provider_token_wallet" ALTER COLUMN "balance" SET DEFAULT 0;

-- AlterTable
ALTER TABLE "service_categories" ADD COLUMN     "lead_fee_coins" INTEGER;

-- AlterTable
ALTER TABLE "users" ADD COLUMN     "phone_verified_at" TIMESTAMP(3);

-- CreateTable
CREATE TABLE "coin_transactions" (
    "id" UUID NOT NULL,
    "provider_id" UUID NOT NULL,
    "type" "CoinTxType" NOT NULL,
    "delta" INTEGER NOT NULL,
    "balance_after" INTEGER NOT NULL,
    "job_id" UUID,
    "bid_id" UUID,
    "booking_id" UUID,
    "top_up_id" UUID,
    "note" TEXT NOT NULL DEFAULT '',
    "created_by_id" UUID,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "coin_transactions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "top_up_requests" (
    "id" UUID NOT NULL,
    "provider_id" UUID NOT NULL,
    "pack_id" TEXT NOT NULL,
    "coins" INTEGER NOT NULL,
    "amount_pkr" INTEGER NOT NULL,
    "method" "PaymentMethod" NOT NULL,
    "reference" TEXT NOT NULL,
    "status" "TopUpStatus" NOT NULL DEFAULT 'PENDING',
    "admin_note" TEXT NOT NULL DEFAULT '',
    "reviewed_by_id" UUID,
    "reviewed_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "top_up_requests_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "otp_challenges" (
    "id" UUID NOT NULL,
    "phone" TEXT NOT NULL,
    "purpose" "OtpPurpose" NOT NULL,
    "code_hash" TEXT NOT NULL,
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "expires_at" TIMESTAMP(3) NOT NULL,
    "consumed_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "otp_challenges_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "refresh_tokens" (
    "id" TEXT NOT NULL,
    "family_id" TEXT NOT NULL,
    "user_id" UUID NOT NULL,
    "claims" JSONB,
    "used_at" TIMESTAMP(3),
    "family_revoked_at" TIMESTAMP(3),
    "expires_at" TIMESTAMP(3) NOT NULL,
    "family_expires_at" TIMESTAMP(3) NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "refresh_tokens_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "coin_transactions_provider_id_created_at_idx" ON "coin_transactions"("provider_id", "created_at");

-- CreateIndex
CREATE UNIQUE INDEX "coin_transactions_type_bid_id_key" ON "coin_transactions"("type", "bid_id");

-- CreateIndex
CREATE UNIQUE INDEX "coin_transactions_type_booking_id_key" ON "coin_transactions"("type", "booking_id");

-- CreateIndex
CREATE UNIQUE INDEX "coin_transactions_type_top_up_id_key" ON "coin_transactions"("type", "top_up_id");

-- CreateIndex
CREATE INDEX "top_up_requests_status_created_at_idx" ON "top_up_requests"("status", "created_at");

-- CreateIndex
CREATE UNIQUE INDEX "top_up_requests_method_reference_key" ON "top_up_requests"("method", "reference");

-- CreateIndex
CREATE INDEX "otp_challenges_phone_purpose_created_at_idx" ON "otp_challenges"("phone", "purpose", "created_at");

-- CreateIndex
CREATE INDEX "refresh_tokens_family_id_idx" ON "refresh_tokens"("family_id");

-- CreateIndex
CREATE INDEX "refresh_tokens_user_id_idx" ON "refresh_tokens"("user_id");

-- CreateIndex
CREATE INDEX "bids_job_id_status_idx" ON "bids"("job_id", "status");

-- CreateIndex
CREATE INDEX "jobs_status_category_id_created_at_idx" ON "jobs"("status", "category_id", "created_at");

-- CreateIndex
CREATE INDEX "jobs_seeker_id_created_at_idx" ON "jobs"("seeker_id", "created_at");

-- AddForeignKey
ALTER TABLE "coin_transactions" ADD CONSTRAINT "coin_transactions_provider_id_fkey" FOREIGN KEY ("provider_id") REFERENCES "providers"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "top_up_requests" ADD CONSTRAINT "top_up_requests_provider_id_fkey" FOREIGN KEY ("provider_id") REFERENCES "providers"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- ── Data migration ──────────────────────────────────────────────

-- Normalise every phone to +923XXXXXXXXX. Rows that cannot be
-- normalised, or whose normalised form is already taken, are left
-- unchanged (they can no longer log in until fixed by an admin).
WITH digits AS (
  SELECT id, regexp_replace(
           translate(phone, '٠١٢٣٤٥٦٧٨٩۰۱۲۳۴۵۶۷۸۹', '01234567890123456789'),
           '[^0-9]', '', 'g') AS d
  FROM "users"
), normalised AS (
  SELECT id,
    CASE
      WHEN d ~ '^00923[0-9]{9}$' THEN '+' || substr(d, 3)
      WHEN d ~ '^923[0-9]{9}$'   THEN '+' || d
      WHEN d ~ '^03[0-9]{9}$'    THEN '+92' || substr(d, 2)
      WHEN d ~ '^3[0-9]{9}$'     THEN '+92' || d
    END AS phone
  FROM digits
), ranked AS (
  SELECT id, phone, row_number() OVER (PARTITION BY phone ORDER BY id) AS rn
  FROM normalised WHERE phone IS NOT NULL
)
UPDATE "users" u SET phone = r.phone
FROM ranked r
WHERE u.id = r.id AND r.rn = 1 AND u.phone <> r.phone
  AND NOT EXISTS (SELECT 1 FROM "users" x WHERE x.phone = r.phone);

-- Existing balances become the opening row of each provider's ledger,
-- so balance == sum(delta) holds from day one.
INSERT INTO "coin_transactions" (id, provider_id, type, delta, balance_after, note, created_at)
SELECT gen_random_uuid(), w.provider_id, 'OPENING_BALANCE', w.balance, w.balance,
       'Balance before the coin ledger existed', now()
FROM "provider_token_wallet" w;

-- Jobs that were already open get the default expiry window.
UPDATE "jobs" SET expires_at = created_at + interval '7 days'
WHERE status = 'PENDING' AND expires_at IS NULL;
