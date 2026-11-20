-- AlterTable
ALTER TABLE "orders" ADD COLUMN     "accepted_at" TIMESTAMP(3),
ADD COLUMN     "colour_revisions" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN     "commission_released_at" TIMESTAMP(3),
ADD COLUMN     "deadline_alerted_at" TIMESTAMP(3),
ADD COLUMN     "delivered_at" TIMESTAMP(3),
ADD COLUMN     "late_reason" TEXT,
ADD COLUMN     "qc_points" INTEGER NOT NULL DEFAULT 100,
ADD COLUMN     "sketch_revisions" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN     "step" TEXT NOT NULL DEFAULT 'brief';

-- CreateTable
CREATE TABLE "order_files" (
    "id" UUID NOT NULL,
    "order_id" UUID NOT NULL,
    "kind" TEXT NOT NULL,
    "version" INTEGER NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'PENDING_QC',
    "preview_file_id" UUID,
    "original_file_id" UUID,
    "jpg_file_id" UUID,
    "source_file_id" UUID,
    "meta_json" JSONB NOT NULL DEFAULT '{}',
    "uploaded_by" UUID,
    "client_note" TEXT,
    "decided_at" TIMESTAMP(3),
    "decided_by" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "order_files_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "order_files_order_id_kind_idx" ON "order_files"("order_id", "kind");

-- AddForeignKey
ALTER TABLE "order_files" ADD CONSTRAINT "order_files_order_id_fkey" FOREIGN KEY ("order_id") REFERENCES "orders"("id") ON DELETE CASCADE ON UPDATE CASCADE;

