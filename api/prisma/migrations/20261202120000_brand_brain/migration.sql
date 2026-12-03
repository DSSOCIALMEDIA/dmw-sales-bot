-- Phase 12: each brand has its own bot settings and its own knowledge.
ALTER TABLE "brands" ADD COLUMN "sells" TEXT NOT NULL DEFAULT 'ART';
ALTER TABLE "brands" ADD COLUMN "tone" TEXT NOT NULL DEFAULT 'friendly';
ALTER TABLE "brands" ADD COLUMN "reply_language" TEXT NOT NULL DEFAULT 'auto';
ALTER TABLE "brands" ADD COLUMN "greeting" TEXT;
ALTER TABLE "brands" ADD COLUMN "order_fields" TEXT;

ALTER TABLE "kb_documents" ADD COLUMN "brand_id" UUID;
CREATE INDEX "kb_documents_brand_id_idx" ON "kb_documents"("brand_id");
ALTER TABLE "kb_documents" ADD CONSTRAINT "kb_documents_brand_id_fkey" FOREIGN KEY ("brand_id") REFERENCES "brands"("id") ON DELETE CASCADE ON UPDATE CASCADE;
