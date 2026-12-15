-- Bulk price rules: every bulk change is one batch that can be undone
ALTER TYPE "PriceChangeReason" ADD VALUE IF NOT EXISTS 'BULK';
ALTER TYPE "PriceChangeReason" ADD VALUE IF NOT EXISTS 'UNDO';

CREATE TABLE "PriceBatch" (
    "id" TEXT NOT NULL,
    "description" TEXT NOT NULL,
    "spec" JSONB NOT NULL,
    "count" INTEGER NOT NULL,
    "actorId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "undoneAt" TIMESTAMP(3),
    CONSTRAINT "PriceBatch_pkey" PRIMARY KEY ("id")
);

ALTER TABLE "PriceChange" ADD COLUMN "batchId" TEXT;
CREATE INDEX "PriceChange_batchId_idx" ON "PriceChange"("batchId");
ALTER TABLE "PriceChange" ADD CONSTRAINT "PriceChange_batchId_fkey" FOREIGN KEY ("batchId") REFERENCES "PriceBatch"("id") ON DELETE SET NULL ON UPDATE CASCADE;
