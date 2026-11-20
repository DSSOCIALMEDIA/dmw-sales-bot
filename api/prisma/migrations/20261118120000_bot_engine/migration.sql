-- AlterTable
ALTER TABLE "leads" ADD COLUMN     "score_breakdown" JSONB NOT NULL DEFAULT '{}',
ADD COLUMN     "stage_before_handover" "LeadStage";

-- AlterTable
ALTER TABLE "briefs" ADD COLUMN     "budget_amount" DECIMAL(12,2),
ADD COLUMN     "budget_currency" VARCHAR(3),
ADD COLUMN     "commercial_use" BOOLEAN,
ADD COLUMN     "occasion" TEXT,
ADD COLUMN     "recipient" TEXT;

-- AlterTable
ALTER TABLE "handovers" ADD COLUMN     "due_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
ADD COLUMN     "kind" TEXT NOT NULL DEFAULT 'general',
ADD COLUMN     "target_role" "Role" NOT NULL DEFAULT 'SELLER';

-- AlterTable
ALTER TABLE "kb_chunks" ADD COLUMN     "document_id" UUID;

-- CreateTable
CREATE TABLE "kb_documents" (
    "id" UUID NOT NULL,
    "title" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "body" TEXT NOT NULL,
    "tags" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "indexed_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "kb_documents_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "bot_jobs" (
    "id" UUID NOT NULL,
    "lead_id" UUID NOT NULL,
    "trigger_message_id" UUID NOT NULL,
    "outbound_message_id" UUID,
    "status" "WebhookStatus" NOT NULL DEFAULT 'PENDING',
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "next_attempt_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "last_error" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "finished_at" TIMESTAMP(3),

    CONSTRAINT "bot_jobs_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ai_config" (
    "id" INTEGER NOT NULL DEFAULT 1,
    "enabled" BOOLEAN NOT NULL DEFAULT false,
    "model" TEXT NOT NULL DEFAULT 'claude-sonnet-5-5',
    "brand_name" TEXT NOT NULL DEFAULT 'Digital Maker World',
    "key_encrypted" TEXT,
    "last_ok_at" TIMESTAMP(3),
    "last_error" TEXT,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ai_config_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "bot_jobs_trigger_message_id_key" ON "bot_jobs"("trigger_message_id");

-- CreateIndex
CREATE INDEX "bot_jobs_status_next_attempt_at_idx" ON "bot_jobs"("status", "next_attempt_at");

-- CreateIndex
CREATE INDEX "bot_jobs_lead_id_status_idx" ON "bot_jobs"("lead_id", "status");

-- CreateIndex
CREATE INDEX "kb_chunks_document_id_idx" ON "kb_chunks"("document_id");

-- AddForeignKey
ALTER TABLE "kb_chunks" ADD CONSTRAINT "kb_chunks_document_id_fkey" FOREIGN KEY ("document_id") REFERENCES "kb_documents"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "bot_jobs" ADD CONSTRAINT "bot_jobs_lead_id_fkey" FOREIGN KEY ("lead_id") REFERENCES "leads"("id") ON DELETE CASCADE ON UPDATE CASCADE;


-- Knowledge search works without an embeddings provider.
CREATE INDEX "kb_chunks_text_search" ON "kb_chunks" USING GIN (to_tsvector('simple', "text"));
