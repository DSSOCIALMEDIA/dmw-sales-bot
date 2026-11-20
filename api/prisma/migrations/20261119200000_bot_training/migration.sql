-- CreateTable
CREATE TABLE "reply_reviews" (
    "id" UUID NOT NULL,
    "message_id" UUID NOT NULL,
    "lead_id" UUID NOT NULL,
    "rating" TEXT NOT NULL,
    "rewrite" TEXT,
    "example_id" UUID,
    "reviewed_by" UUID,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "reply_reviews_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "test_runs" (
    "id" UUID NOT NULL,
    "prompt_version" INTEGER NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'RUNNING',
    "passed" INTEGER NOT NULL DEFAULT 0,
    "total" INTEGER NOT NULL DEFAULT 0,
    "results_json" JSONB NOT NULL DEFAULT '[]',
    "error" TEXT,
    "started_by" UUID,
    "started_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "finished_at" TIMESTAMP(3),

    CONSTRAINT "test_runs_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "reply_reviews_message_id_key" ON "reply_reviews"("message_id");

-- CreateIndex
CREATE INDEX "reply_reviews_created_at_idx" ON "reply_reviews"("created_at");

-- CreateIndex
CREATE INDEX "test_runs_prompt_version_idx" ON "test_runs"("prompt_version");

