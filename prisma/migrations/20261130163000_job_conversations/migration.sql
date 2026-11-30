-- AlterTable
ALTER TABLE "conversations" ALTER COLUMN "booking_id" DROP NOT NULL;

-- CreateIndex
CREATE UNIQUE INDEX "conversations_job_id_key" ON "conversations"("job_id");
