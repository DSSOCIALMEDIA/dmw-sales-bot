-- Phase 19: Listings (our offers) and their version for each platform.
CREATE TABLE "listings" (
    "id" UUID NOT NULL,
    "brand_id" UUID NOT NULL,
    "map_item_id" UUID,
    "catalog_item_id" UUID,
    "title" TEXT NOT NULL,
    "pitch" TEXT NOT NULL DEFAULT '',
    "description" TEXT NOT NULL DEFAULT '',
    "category" TEXT,
    "price" DECIMAL(12,2),
    "price_from" BOOLEAN NOT NULL DEFAULT false,
    "currency" VARCHAR(3),
    "delivery_days" INTEGER,
    "included" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "tags" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "countries" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "images" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "url" TEXT,
    "status" TEXT NOT NULL DEFAULT 'DRAFT',
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "listings_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "listings_brand_id_status_idx" ON "listings"("brand_id", "status");
ALTER TABLE "listings" ADD CONSTRAINT "listings_brand_id_fkey" FOREIGN KEY ("brand_id") REFERENCES "brands"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "listings" ADD CONSTRAINT "listings_map_item_id_fkey" FOREIGN KEY ("map_item_id") REFERENCES "site_map_items"("id") ON DELETE SET NULL ON UPDATE CASCADE;

CREATE TABLE "listing_posts" (
    "id" UUID NOT NULL,
    "listing_id" UUID NOT NULL,
    "platform" TEXT NOT NULL,
    "connector_id" UUID,
    "title" TEXT NOT NULL DEFAULT '',
    "text" TEXT NOT NULL DEFAULT '',
    "status" TEXT NOT NULL DEFAULT 'DRAFT',
    "external_id" TEXT,
    "external_url" TEXT,
    "last_sync_at" TIMESTAMP(3),
    "last_error" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "listing_posts_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "listing_posts_listing_id_platform_key" ON "listing_posts"("listing_id", "platform");
ALTER TABLE "listing_posts" ADD CONSTRAINT "listing_posts_listing_id_fkey" FOREIGN KEY ("listing_id") REFERENCES "listings"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "kb_documents" ADD COLUMN "listing_id" UUID;
CREATE INDEX "kb_documents_listing_id_idx" ON "kb_documents"("listing_id");
ALTER TABLE "kb_documents" ADD CONSTRAINT "kb_documents_listing_id_fkey" FOREIGN KEY ("listing_id") REFERENCES "listings"("id") ON DELETE CASCADE ON UPDATE CASCADE;
