-- Phase 13: product catalog and cash on delivery orders for GOODS brands.
ALTER TABLE "brands" ADD COLUMN "currency" TEXT NOT NULL DEFAULT 'PKR';
ALTER TABLE "brands" ADD COLUMN "delivery_fee" DECIMAL(12,2) NOT NULL DEFAULT 0;
ALTER TABLE "brands" ADD COLUMN "free_delivery_over" DECIMAL(12,2);

CREATE TABLE "catalog_items" (
    "id" UUID NOT NULL,
    "brand_id" UUID NOT NULL,
    "code" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "description" TEXT,
    "price" DECIMAL(12,2) NOT NULL,
    "options" TEXT,
    "in_stock" BOOLEAN NOT NULL DEFAULT true,
    "image" BYTEA,
    "image_mime" TEXT,
    "image_url" TEXT,
    "source_url" TEXT,
    "sort" INTEGER NOT NULL DEFAULT 0,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "catalog_items_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "catalog_items_brand_id_code_key" ON "catalog_items"("brand_id", "code");
ALTER TABLE "catalog_items" ADD CONSTRAINT "catalog_items_brand_id_fkey" FOREIGN KEY ("brand_id") REFERENCES "brands"("id") ON DELETE CASCADE ON UPDATE CASCADE;

CREATE TABLE "cod_orders" (
    "id" UUID NOT NULL,
    "number" INTEGER,
    "brand_id" UUID,
    "lead_id" UUID,
    "status" TEXT NOT NULL DEFAULT 'DRAFT',
    "items" JSONB NOT NULL DEFAULT '[]',
    "subtotal" DECIMAL(12,2) NOT NULL,
    "delivery_fee" DECIMAL(12,2) NOT NULL DEFAULT 0,
    "total" DECIMAL(12,2) NOT NULL,
    "currency" TEXT NOT NULL,
    "customer_name" TEXT NOT NULL,
    "phone" TEXT NOT NULL,
    "city" TEXT NOT NULL,
    "address" TEXT NOT NULL,
    "notes" TEXT,
    "tracking" TEXT,
    "cancel_reason" TEXT,
    "placed_at" TIMESTAMP(3),
    "confirmed_at" TIMESTAMP(3),
    "shipped_at" TIMESTAMP(3),
    "delivered_at" TIMESTAMP(3),
    "cancelled_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "cod_orders_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "cod_orders_number_key" ON "cod_orders"("number");
CREATE INDEX "cod_orders_brand_id_status_idx" ON "cod_orders"("brand_id", "status");
CREATE INDEX "cod_orders_lead_id_idx" ON "cod_orders"("lead_id");
ALTER TABLE "cod_orders" ADD CONSTRAINT "cod_orders_brand_id_fkey" FOREIGN KEY ("brand_id") REFERENCES "brands"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "cod_orders" ADD CONSTRAINT "cod_orders_lead_id_fkey" FOREIGN KEY ("lead_id") REFERENCES "leads"("id") ON DELETE SET NULL ON UPDATE CASCADE;
-- Order numbers start at 1001 and are given when the client says YES.
CREATE SEQUENCE "cod_orders_number_seq" START WITH 1001;
