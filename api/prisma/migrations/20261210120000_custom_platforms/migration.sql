-- Phase 16: other chat apps connected through a webhook.
CREATE TABLE "custom_platforms" (
    "id" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "slug" TEXT NOT NULL,
    "brand_id" UUID,
    "mode" TEXT NOT NULL DEFAULT 'AUTO',
    "enabled" BOOLEAN NOT NULL DEFAULT true,
    "inbound_secret" TEXT NOT NULL,
    "reply_url" TEXT,
    "signing_secret" TEXT NOT NULL,
    "reply_header_encrypted" TEXT,
    "last_in_at" TIMESTAMP(3),
    "last_out_at" TIMESTAMP(3),
    "last_error" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "custom_platforms_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "custom_platforms_slug_key" ON "custom_platforms"("slug");
ALTER TABLE "custom_platforms" ADD CONSTRAINT "custom_platforms_brand_id_fkey" FOREIGN KEY ("brand_id") REFERENCES "brands"("id") ON DELETE SET NULL ON UPDATE CASCADE;
