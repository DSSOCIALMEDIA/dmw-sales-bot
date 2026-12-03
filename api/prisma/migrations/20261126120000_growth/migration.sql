-- Phase 9 (PDF Phase 2): merch and prints, abandoned checkouts, occasions, referrals.

-- AlterTable
ALTER TABLE "orders" ADD COLUMN "resale_allowed" BOOLEAN,
ADD COLUMN "resale_decided_at" TIMESTAMP(3);

-- AlterTable
ALTER TABLE "followups" ADD COLUMN "ref_id" UUID;

-- CreateTable
CREATE TABLE "shop_products" (
    "id" UUID NOT NULL,
    "kind" TEXT NOT NULL DEFAULT 'merch',
    "title" TEXT NOT NULL,
    "shopify_product_id" TEXT NOT NULL,
    "shopify_variant_id" TEXT NOT NULL,
    "handle" TEXT NOT NULL,
    "variant_title" TEXT,
    "price" DECIMAL(12,2) NOT NULL,
    "currency" VARCHAR(3) NOT NULL,
    "image_url" TEXT,
    "product_url" TEXT,
    "mockup" BYTEA,
    "mockup_mime" TEXT,
    "print_area" JSONB NOT NULL DEFAULT '{"x":30,"y":25,"w":40,"h":40}',
    "active" BOOLEAN NOT NULL DEFAULT true,
    "sort" INTEGER NOT NULL DEFAULT 0,
    "price_checked_at" TIMESTAMP(3),
    "last_error" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "shop_products_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "upsell_clicks" (
    "id" UUID NOT NULL,
    "product_id" UUID NOT NULL,
    "lead_id" UUID NOT NULL,
    "order_id" UUID,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "upsell_clicks_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "shopify_checkouts" (
    "id" UUID NOT NULL,
    "token" TEXT NOT NULL,
    "lead_id" UUID,
    "email" TEXT,
    "phone" TEXT,
    "url" TEXT,
    "total" DECIMAL(12,2),
    "currency" VARCHAR(3),
    "items" TEXT NOT NULL DEFAULT '',
    "upsell_order" UUID,
    "upsell_product" UUID,
    "started_at" TIMESTAMP(3) NOT NULL,
    "completed_at" TIMESTAMP(3),
    "reminded_at" TIMESTAMP(3),
    "recovered" BOOLEAN NOT NULL DEFAULT false,
    "received_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "shopify_checkouts_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "occasions" (
    "id" UUID NOT NULL,
    "lead_id" UUID NOT NULL,
    "label" TEXT NOT NULL,
    "month" INTEGER NOT NULL,
    "day" INTEGER NOT NULL,
    "source" TEXT NOT NULL DEFAULT 'manual',
    "active" BOOLEAN NOT NULL DEFAULT true,
    "last_reminded_at" TIMESTAMP(3),
    "created_by" UUID,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "occasions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "referrals" (
    "id" UUID NOT NULL,
    "code" TEXT NOT NULL,
    "referrer_lead_id" UUID NOT NULL,
    "referred_lead_id" UUID NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'LINKED',
    "discount_percent" INTEGER NOT NULL,
    "reward_percent" INTEGER NOT NULL,
    "discount_quote_id" UUID,
    "converted_at" TIMESTAMP(3),
    "reward_quote_id" UUID,
    "reward_used_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "referrals_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "upsell_clicks_created_at_idx" ON "upsell_clicks"("created_at");

-- CreateIndex
CREATE INDEX "upsell_clicks_lead_id_idx" ON "upsell_clicks"("lead_id");

-- CreateIndex
CREATE UNIQUE INDEX "shopify_checkouts_token_key" ON "shopify_checkouts"("token");

-- CreateIndex
CREATE INDEX "shopify_checkouts_completed_at_reminded_at_idx" ON "shopify_checkouts"("completed_at", "reminded_at");

-- CreateIndex
CREATE INDEX "shopify_checkouts_lead_id_idx" ON "shopify_checkouts"("lead_id");

-- CreateIndex
CREATE INDEX "occasions_lead_id_idx" ON "occasions"("lead_id");

-- CreateIndex
CREATE UNIQUE INDEX "referrals_referred_lead_id_key" ON "referrals"("referred_lead_id");

-- CreateIndex
CREATE INDEX "referrals_referrer_lead_id_idx" ON "referrals"("referrer_lead_id");

-- AddForeignKey
ALTER TABLE "upsell_clicks" ADD CONSTRAINT "upsell_clicks_product_id_fkey" FOREIGN KEY ("product_id") REFERENCES "shop_products"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "occasions" ADD CONSTRAINT "occasions_lead_id_fkey" FOREIGN KEY ("lead_id") REFERENCES "leads"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "referrals" ADD CONSTRAINT "referrals_referrer_lead_id_fkey" FOREIGN KEY ("referrer_lead_id") REFERENCES "leads"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "referrals" ADD CONSTRAINT "referrals_referred_lead_id_fkey" FOREIGN KEY ("referred_lead_id") REFERENCES "leads"("id") ON DELETE CASCADE ON UPDATE CASCADE;
