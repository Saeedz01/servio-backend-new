-- CreateEnum
CREATE TYPE "AiReviewStatus" AS ENUM ('SUGGESTED', 'APPROVED', 'REJECTED');

-- CreateEnum
CREATE TYPE "AiEntrySource" AS ENUM ('LEARNED', 'ADMIN');

-- CreateTable
CREATE TABLE "ai_turns" (
    "id" UUID NOT NULL,
    "user_id" UUID,
    "kind" TEXT NOT NULL,
    "input_text" TEXT NOT NULL,
    "input_lang" TEXT,
    "ui_lang" TEXT,
    "engine" TEXT NOT NULL,
    "output" JSONB NOT NULL,
    "latency_ms" INTEGER NOT NULL,
    "cost_usd" DOUBLE PRECISION NOT NULL DEFAULT 0,
    "job_id" UUID,
    "outcome" JSONB,
    "corrected_fields" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ai_turns_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ai_usage" (
    "id" UUID NOT NULL,
    "kind" TEXT NOT NULL,
    "label" TEXT NOT NULL,
    "model" TEXT NOT NULL,
    "input_tokens" INTEGER NOT NULL DEFAULT 0,
    "output_tokens" INTEGER NOT NULL DEFAULT 0,
    "audio_seconds" DOUBLE PRECISION NOT NULL DEFAULT 0,
    "cost_usd" DOUBLE PRECISION NOT NULL,
    "user_id" UUID,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ai_usage_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ai_lexicon" (
    "id" UUID NOT NULL,
    "term" TEXT NOT NULL,
    "meaning" TEXT NOT NULL,
    "category_slug" TEXT,
    "status" "AiReviewStatus" NOT NULL DEFAULT 'SUGGESTED',
    "source" "AiEntrySource" NOT NULL,
    "hits" INTEGER NOT NULL DEFAULT 1,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ai_lexicon_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ai_examples" (
    "id" UUID NOT NULL,
    "text" TEXT NOT NULL,
    "expected" JSONB NOT NULL,
    "status" "AiReviewStatus" NOT NULL DEFAULT 'SUGGESTED',
    "source" "AiEntrySource" NOT NULL,
    "turn_id" UUID,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ai_examples_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "ai_turns_created_at_idx" ON "ai_turns"("created_at");

-- CreateIndex
CREATE INDEX "ai_turns_user_id_created_at_idx" ON "ai_turns"("user_id", "created_at");

-- CreateIndex
CREATE INDEX "ai_usage_created_at_idx" ON "ai_usage"("created_at");

-- CreateIndex
CREATE UNIQUE INDEX "ai_lexicon_term_key" ON "ai_lexicon"("term");

-- CreateIndex
CREATE UNIQUE INDEX "ai_examples_turn_id_key" ON "ai_examples"("turn_id");

-- CreateIndex
CREATE INDEX "ai_examples_status_idx" ON "ai_examples"("status");
