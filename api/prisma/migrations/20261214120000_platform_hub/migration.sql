-- Phase 18: Platform Hub. Connectors (Telegram, mailbox, feed, hand-only sites) and reply drafts.
CREATE TABLE "connectors" (
    "id" UUID NOT NULL,
    "brand_id" UUID,
    "platform" TEXT NOT NULL,
    "slug" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "abilities" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "mode" TEXT NOT NULL DEFAULT 'ASSIST',
    "enabled" BOOLEAN NOT NULL DEFAULT true,
    "config" JSONB NOT NULL DEFAULT '{}',
    "secrets_encrypted" TEXT,
    "inbound_key" TEXT NOT NULL,
    "max_length" INTEGER NOT NULL DEFAULT 4000,
    "style_note" TEXT,
    "last_in_at" TIMESTAMP(3),
    "last_out_at" TIMESTAMP(3),
    "last_check_at" TIMESTAMP(3),
    "last_error" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "connectors_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "connectors_slug_key" ON "connectors"("slug");
ALTER TABLE "connectors" ADD CONSTRAINT "connectors_brand_id_fkey" FOREIGN KEY ("brand_id") REFERENCES "brands"("id") ON DELETE SET NULL ON UPDATE CASCADE;

CREATE TABLE "reply_drafts" (
    "id" UUID NOT NULL,
    "lead_id" UUID NOT NULL,
    "connector_id" UUID,
    "message_id" UUID,
    "text" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'WAITING',
    "open_url" TEXT,
    "error" TEXT,
    "acted_by" UUID,
    "acted_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "reply_drafts_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "reply_drafts_status_created_at_idx" ON "reply_drafts"("status", "created_at");
ALTER TABLE "reply_drafts" ADD CONSTRAINT "reply_drafts_lead_id_fkey" FOREIGN KEY ("lead_id") REFERENCES "leads"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "reply_drafts" ADD CONSTRAINT "reply_drafts_connector_id_fkey" FOREIGN KEY ("connector_id") REFERENCES "connectors"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- Client requests grow out of the phase 15 radar list: same table, nothing moved, nothing lost.
ALTER TABLE "prospects" ADD COLUMN "connector_id" UUID;
ALTER TABLE "prospects" ADD COLUMN "summary" TEXT;
ALTER TABLE "prospects" ADD COLUMN "deadline" TEXT;
ALTER TABLE "prospects" ADD COLUMN "links" JSONB NOT NULL DEFAULT '[]';
ALTER TABLE "prospects" ADD COLUMN "email" TEXT;
ALTER TABLE "prospects" ADD COLUMN "phone" TEXT;
ALTER TABLE "prospects" ADD COLUMN "matched_listing_id" UUID;
ALTER TABLE "prospects" ADD COLUMN "draft_reply" TEXT;
