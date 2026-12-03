-- Phase 15: Interested People radar. Public posts where people ask for what a brand sells.
CREATE TABLE "prospect_profiles" (
    "brand_id" UUID NOT NULL,
    "enabled" BOOLEAN NOT NULL DEFAULT true,
    "summary" TEXT,
    "keywords" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "phrases" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "subreddits" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "tumblr_tags" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "exclude" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "countries" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "sources" TEXT[] DEFAULT ARRAY['REDDIT', 'BLUESKY', 'TUMBLR']::TEXT[],
    "min_score" INTEGER NOT NULL DEFAULT 40,
    "last_scan_at" TIMESTAMP(3),
    "last_found" INTEGER,
    "last_error" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "prospect_profiles_pkey" PRIMARY KEY ("brand_id")
);
ALTER TABLE "prospect_profiles" ADD CONSTRAINT "prospect_profiles_brand_id_fkey" FOREIGN KEY ("brand_id") REFERENCES "brands"("id") ON DELETE CASCADE ON UPDATE CASCADE;

CREATE TABLE "prospects" (
    "id" UUID NOT NULL,
    "brand_id" UUID NOT NULL,
    "source" TEXT NOT NULL,
    "external_id" TEXT NOT NULL,
    "author" TEXT NOT NULL,
    "author_url" TEXT,
    "title" TEXT,
    "text" TEXT NOT NULL,
    "url" TEXT NOT NULL,
    "community" TEXT,
    "budget_text" TEXT,
    "budget_min" DOUBLE PRECISION,
    "countries" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "matched" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "score" INTEGER NOT NULL,
    "posted_at" TIMESTAMP(3) NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'NEW',
    "lead_id" UUID,
    "acted_by" UUID,
    "acted_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "prospects_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "prospects_brand_id_source_external_id_key" ON "prospects"("brand_id", "source", "external_id");
CREATE INDEX "prospects_brand_id_status_posted_at_idx" ON "prospects"("brand_id", "status", "posted_at");
ALTER TABLE "prospects" ADD CONSTRAINT "prospects_brand_id_fkey" FOREIGN KEY ("brand_id") REFERENCES "brands"("id") ON DELETE CASCADE ON UPDATE CASCADE;

CREATE TABLE "prospect_settings" (
    "id" INTEGER NOT NULL DEFAULT 1,
    "bluesky_handle" TEXT,
    "secrets_encrypted" TEXT,
    "scan_minutes" INTEGER NOT NULL DEFAULT 120,
    "source_status" JSONB NOT NULL DEFAULT '{}',
    "updated_at" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "prospect_settings_pkey" PRIMARY KEY ("id")
);
