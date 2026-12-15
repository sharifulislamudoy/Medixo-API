-- Simple pricing: one minimum profit, prices protected automatically
ALTER TYPE "PriceChangeReason" ADD VALUE IF NOT EXISTS 'AUTO';
ALTER TABLE "PricingRule" ADD COLUMN "newProductDiscount" DOUBLE PRECISION;
-- make sure the one setting row exists (1.5% minimum profit on cost)
INSERT INTO "PricingRule" ("id", "minMargin", "maxMargin", "updatedAt")
VALUES ('default', 1.5, 100, NOW())
ON CONFLICT ("id") DO NOTHING;
