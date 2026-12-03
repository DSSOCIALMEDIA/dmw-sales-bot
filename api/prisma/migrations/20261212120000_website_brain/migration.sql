-- Phase 17: Website Brain. The bot reads a whole website and keeps a map of its sections.
CREATE TABLE "site_sources" (
    "id" UUID NOT NULL,
    "brand_id" UUID,
    "url" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'idle',
    "progress" TEXT,
    "error" TEXT,
    "pages_found" INTEGER NOT NULL DEFAULT 0,
    "auto_refresh" BOOLEAN NOT NULL DEFAULT true,
    "last_read_at" TIMESTAMP(3),
    "next_read_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "site_sources_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "site_sources_brand_id_idx" ON "site_sources"("brand_id");
ALTER TABLE "site_sources" ADD CONSTRAINT "site_sources_brand_id_fkey" FOREIGN KEY ("brand_id") REFERENCES "brands"("id") ON DELETE CASCADE ON UPDATE CASCADE;

CREATE TABLE "site_pages" (
    "id" UUID NOT NULL,
    "source_id" UUID NOT NULL,
    "url" TEXT NOT NULL,
    "title" TEXT,
    "method" TEXT NOT NULL DEFAULT 'html',
    "words" INTEGER NOT NULL DEFAULT 0,
    "status" TEXT NOT NULL DEFAULT 'ok',
    "error" TEXT,
    "text" TEXT NOT NULL DEFAULT '',
    "read_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "site_pages_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "site_pages_source_id_url_key" ON "site_pages"("source_id", "url");
ALTER TABLE "site_pages" ADD CONSTRAINT "site_pages_source_id_fkey" FOREIGN KEY ("source_id") REFERENCES "site_sources"("id") ON DELETE CASCADE ON UPDATE CASCADE;

CREATE TABLE "site_map_items" (
    "id" UUID NOT NULL,
    "source_id" UUID NOT NULL,
    "section" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "summary" TEXT NOT NULL DEFAULT '',
    "facts" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "price" TEXT,
    "source_url" TEXT NOT NULL,
    "origin" TEXT NOT NULL DEFAULT 'page',
    "hidden" BOOLEAN NOT NULL DEFAULT false,
    "edited" BOOLEAN NOT NULL DEFAULT false,
    "pending_json" JSONB,
    "position" INTEGER NOT NULL DEFAULT 0,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "site_map_items_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "site_map_items_source_id_idx" ON "site_map_items"("source_id");
ALTER TABLE "site_map_items" ADD CONSTRAINT "site_map_items_source_id_fkey" FOREIGN KEY ("source_id") REFERENCES "site_sources"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "kb_documents" ADD COLUMN "map_item_id" UUID;
CREATE INDEX "kb_documents_map_item_id_idx" ON "kb_documents"("map_item_id");
ALTER TABLE "kb_documents" ADD CONSTRAINT "kb_documents_map_item_id_fkey" FOREIGN KEY ("map_item_id") REFERENCES "site_map_items"("id") ON DELETE CASCADE ON UPDATE CASCADE;
