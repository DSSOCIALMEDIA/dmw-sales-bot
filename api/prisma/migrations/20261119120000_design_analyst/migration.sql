-- AlterTable
ALTER TABLE "design_reports" ADD COLUMN     "attachment_index" INTEGER,
ADD COLUMN     "copy_risk" "RiskLevel" NOT NULL DEFAULT 'NONE',
ADD COLUMN     "error" TEXT,
ADD COLUMN     "message_id" UUID,
ADD COLUMN     "reviewed_at" TIMESTAMP(3),
ADD COLUMN     "reviewed_by" UUID,
ADD COLUMN     "updated_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP;

-- AlterTable
ALTER TABLE "ai_config" ADD COLUMN     "groq_vision_model" TEXT NOT NULL DEFAULT 'qwen/qwen3.8-27b';

-- CreateIndex
CREATE UNIQUE INDEX "design_reports_message_id_attachment_index_key" ON "design_reports"("message_id", "attachment_index");

