-- Phase 10: campaigns (country, website, keyword, sample pictures, auto quote).
CREATE TABLE "campaigns" (
    "id" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "countries" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "website_url" TEXT,
    "website_json" JSONB NOT NULL DEFAULT '{}',
    "website_read_at" TIMESTAMP(3),
    "website_error" TEXT,
    "keyword" TEXT,
    "notes" TEXT,
    "target_orders" INTEGER NOT NULL DEFAULT 0,
    "auto_quote" BOOLEAN NOT NULL DEFAULT false,
    "active" BOOLEAN NOT NULL DEFAULT true,
    "created_by" UUID,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "campaigns_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "campaign_images" (
    "id" UUID NOT NULL,
    "campaign_id" UUID NOT NULL,
    "data" BYTEA NOT NULL,
    "mime" TEXT NOT NULL,
    "caption" TEXT,
    "sort" INTEGER NOT NULL DEFAULT 0,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "campaign_images_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "campaign_images_campaign_id_idx" ON "campaign_images"("campaign_id");

ALTER TABLE "campaign_images" ADD CONSTRAINT "campaign_images_campaign_id_fkey" FOREIGN KEY ("campaign_id") REFERENCES "campaigns"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "leads" ADD COLUMN "campaign_id" UUID;
ALTER TABLE "leads" ADD COLUMN "samples_sent_at" TIMESTAMP(3);

CREATE INDEX "leads_campaign_id_idx" ON "leads"("campaign_id");

ALTER TABLE "leads" ADD CONSTRAINT "leads_campaign_id_fkey" FOREIGN KEY ("campaign_id") REFERENCES "campaigns"("id") ON DELETE SET NULL ON UPDATE CASCADE;
