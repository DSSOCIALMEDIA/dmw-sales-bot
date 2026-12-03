-- Phase 11: brands and many connected accounts per brand.
CREATE TABLE "brands" (
    "id" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "color" TEXT NOT NULL DEFAULT '#0EA5E9',
    "website_url" TEXT,
    "bot_notes" TEXT,
    "is_default" BOOLEAN NOT NULL DEFAULT false,
    "active" BOOLEAN NOT NULL DEFAULT true,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "brands_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "channel_accounts" (
    "id" UUID NOT NULL,
    "brand_id" UUID NOT NULL,
    "channel" "Channel" NOT NULL,
    "label" TEXT NOT NULL,
    "external_id" TEXT NOT NULL,
    "username" TEXT,
    "secrets_encrypted" TEXT NOT NULL,
    "enabled" BOOLEAN NOT NULL DEFAULT true,
    "campaign_id" UUID,
    "seller_id" UUID,
    "last_event_at" TIMESTAMP(3),
    "last_error" TEXT,
    "created_by" UUID,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "channel_accounts_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "channel_accounts_channel_external_id_key" ON "channel_accounts"("channel", "external_id");
CREATE INDEX "channel_accounts_brand_id_idx" ON "channel_accounts"("brand_id");
ALTER TABLE "channel_accounts" ADD CONSTRAINT "channel_accounts_brand_id_fkey" FOREIGN KEY ("brand_id") REFERENCES "brands"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "channel_accounts" ADD CONSTRAINT "channel_accounts_campaign_id_fkey" FOREIGN KEY ("campaign_id") REFERENCES "campaigns"("id") ON DELETE SET NULL ON UPDATE CASCADE;

ALTER TABLE "leads" ADD COLUMN "brand_id" UUID;
ALTER TABLE "leads" ADD COLUMN "account_id" UUID;
CREATE INDEX "leads_brand_id_idx" ON "leads"("brand_id");
CREATE INDEX "leads_account_id_idx" ON "leads"("account_id");
ALTER TABLE "leads" ADD CONSTRAINT "leads_brand_id_fkey" FOREIGN KEY ("brand_id") REFERENCES "brands"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "leads" ADD CONSTRAINT "leads_account_id_fkey" FOREIGN KEY ("account_id") REFERENCES "channel_accounts"("id") ON DELETE SET NULL ON UPDATE CASCADE;

ALTER TABLE "campaigns" ADD COLUMN "brand_id" UUID;
CREATE INDEX "campaigns_brand_id_idx" ON "campaigns"("brand_id");
ALTER TABLE "campaigns" ADD CONSTRAINT "campaigns_brand_id_fkey" FOREIGN KEY ("brand_id") REFERENCES "brands"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- The first brand keeps everything from before.
INSERT INTO "brands" ("id", "name", "website_url", "is_default", "updated_at")
VALUES ('00000000-0000-4000-8000-00000000d0a1', 'Digital Maker World', 'https://digitalmaker.world', true, CURRENT_TIMESTAMP);
ALTER TABLE "leads" ALTER COLUMN "brand_id" SET DEFAULT '00000000-0000-4000-8000-00000000d0a1';
UPDATE "leads" SET "brand_id" = '00000000-0000-4000-8000-00000000d0a1' WHERE "brand_id" IS NULL;
UPDATE "campaigns" SET "brand_id" = '00000000-0000-4000-8000-00000000d0a1' WHERE "brand_id" IS NULL;
