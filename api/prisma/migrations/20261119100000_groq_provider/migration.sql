-- AlterTable
ALTER TABLE "ai_config" ADD COLUMN     "groq_key_encrypted" TEXT,
ADD COLUMN     "groq_model" TEXT NOT NULL DEFAULT 'openai/gpt-oss-120b';

