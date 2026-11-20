-- CreateEnum
CREATE TYPE "WebhookStatus" AS ENUM ('PENDING', 'PROCESSING', 'DONE', 'FAILED');

-- DropIndex
DROP INDEX "leads_channel_handle_idx";

-- AlterTable
ALTER TABLE "leads" ADD COLUMN     "last_client_message_at" TIMESTAMP(3),
ADD COLUMN     "last_message_at" TIMESTAMP(3),
ADD COLUMN     "last_message_preview" TEXT,
ADD COLUMN     "last_read_at" TIMESTAMP(3);

-- CreateTable
CREATE TABLE "channel_connections" (
    "channel" "Channel" NOT NULL,
    "enabled" BOOLEAN NOT NULL DEFAULT false,
    "public_config" JSONB NOT NULL DEFAULT '{}',
    "secrets_encrypted" TEXT,
    "last_webhook_at" TIMESTAMP(3),
    "last_error" TEXT,
    "updated_by_id" UUID,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "channel_connections_pkey" PRIMARY KEY ("channel")
);

-- CreateTable
CREATE TABLE "webhook_events" (
    "id" UUID NOT NULL,
    "channel" "Channel" NOT NULL,
    "dedupe_key" TEXT NOT NULL,
    "payload" JSONB NOT NULL,
    "status" "WebhookStatus" NOT NULL DEFAULT 'PENDING',
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "next_attempt_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "last_error" TEXT,
    "received_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "processed_at" TIMESTAMP(3),

    CONSTRAINT "webhook_events_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "webhook_events_dedupe_key_key" ON "webhook_events"("dedupe_key");

-- CreateIndex
CREATE INDEX "webhook_events_status_next_attempt_at_idx" ON "webhook_events"("status", "next_attempt_at");

-- CreateIndex
CREATE INDEX "leads_phone_idx" ON "leads"("phone");

-- CreateIndex
CREATE INDEX "leads_email_idx" ON "leads"("email");

-- CreateIndex
CREATE INDEX "leads_last_message_at_idx" ON "leads"("last_message_at");

-- CreateIndex
CREATE UNIQUE INDEX "leads_channel_handle_key" ON "leads"("channel", "handle");

