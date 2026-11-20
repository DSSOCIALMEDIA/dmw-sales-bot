-- AlterTable
ALTER TABLE "ai_config" ADD COLUMN     "gemini_key_encrypted" TEXT,
ADD COLUMN     "gemini_model" TEXT NOT NULL DEFAULT 'gemini-3.1-flash-lite',
ADD COLUMN     "provider" TEXT NOT NULL DEFAULT 'claude';

