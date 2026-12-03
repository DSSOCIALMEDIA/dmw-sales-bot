-- Phase 14: saved lists of interested people, for Meta Custom Audiences and follow-up work.
CREATE TABLE "audiences" (
    "id" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "brand_id" UUID,
    "filters" JSONB NOT NULL DEFAULT '{}',
    "last_count" INTEGER,
    "last_export_at" TIMESTAMP(3),
    "created_by" UUID,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "audiences_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "audiences_brand_id_idx" ON "audiences"("brand_id");
ALTER TABLE "audiences" ADD CONSTRAINT "audiences_brand_id_fkey" FOREIGN KEY ("brand_id") REFERENCES "brands"("id") ON DELETE CASCADE ON UPDATE CASCADE;
