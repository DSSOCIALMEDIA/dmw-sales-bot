-- AlterEnum
ALTER TYPE "PaymentMethod" ADD VALUE 'OTHER';

-- AlterTable
ALTER TABLE "quotes" ADD COLUMN     "agreed_via" TEXT,
ADD COLUMN     "cancelled_at" TIMESTAMP(3),
ADD COLUMN     "created_by" UUID,
ADD COLUMN     "delivery_date" TIMESTAMP(3),
ADD COLUMN     "inputs_json" JSONB NOT NULL DEFAULT '{}',
ADD COLUMN     "invoice_url" TEXT,
ADD COLUMN     "license" TEXT NOT NULL DEFAULT 'personal',
ADD COLUMN     "public_token" TEXT,
ADD COLUMN     "revisions" TEXT,
ADD COLUMN     "shopify_draft_order_id" TEXT,
ADD COLUMN     "size_format" TEXT,
ADD COLUMN     "status" TEXT NOT NULL DEFAULT 'SENT',
ADD COLUMN     "summary" TEXT NOT NULL DEFAULT '';

-- AlterTable
ALTER TABLE "payments" ADD COLUMN     "checks_json" JSONB NOT NULL DEFAULT '{}',
ADD COLUMN     "currency" VARCHAR(3),
ADD COLUMN     "paid_on" TIMESTAMP(3),
ADD COLUMN     "proof_file_id" UUID,
ADD COLUMN     "reference" TEXT,
ADD COLUMN     "reject_reason" TEXT,
ADD COLUMN     "submitted_via" TEXT;

-- AlterTable
ALTER TABLE "orders" ADD COLUMN     "partner_commission" DECIMAL(12,2),
ADD COLUMN     "partner_id" UUID;

-- CreateTable
CREATE TABLE "shopify_config" (
    "id" INTEGER NOT NULL DEFAULT 1,
    "enabled" BOOLEAN NOT NULL DEFAULT false,
    "shop_domain" TEXT NOT NULL DEFAULT '',
    "api_version" TEXT NOT NULL DEFAULT '2026-10',
    "client_id" TEXT NOT NULL DEFAULT '',
    "client_secret_encrypted" TEXT,
    "admin_token_encrypted" TEXT,
    "cached_token_encrypted" TEXT,
    "token_expires_at" TIMESTAMP(3),
    "last_ok_at" TIMESTAMP(3),
    "last_error" TEXT,
    "last_webhook_at" TIMESTAMP(3),
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "shopify_config_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "quotes_public_token_key" ON "quotes"("public_token");

-- CreateIndex
CREATE UNIQUE INDEX "quotes_shopify_draft_order_id_key" ON "quotes"("shopify_draft_order_id");

