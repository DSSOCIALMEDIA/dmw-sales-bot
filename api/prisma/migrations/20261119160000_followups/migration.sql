-- AlterTable
ALTER TABLE "leads" ADD COLUMN     "followups_paused" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "opted_out" BOOLEAN NOT NULL DEFAULT false;

-- AlterTable
ALTER TABLE "followups" ADD COLUMN     "anchor_at" TIMESTAMP(3),
ADD COLUMN     "cancel_reason" TEXT,
ADD COLUMN     "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
ADD COLUMN     "done_by" UUID,
ADD COLUMN     "message_id" UUID,
ADD COLUMN     "text" TEXT;

-- CreateIndex
CREATE INDEX "followups_sent_at_idx" ON "followups"("sent_at");

