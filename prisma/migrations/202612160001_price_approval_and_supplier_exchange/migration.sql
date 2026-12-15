-- Price approval (margin range on cost, market limit, price history, market prices) and supplier exchange.

ALTER TYPE "StockMovementType" ADD VALUE IF NOT EXISTS 'SUPPLIER_EXCHANGE_OUT';
ALTER TYPE "StockMovementType" ADD VALUE IF NOT EXISTS 'SUPPLIER_EXCHANGE_IN';

CREATE TYPE "PriceChangeReason" AS ENUM ('LOW_MARGIN', 'HIGH_MARGIN', 'ABOVE_MARKET', 'LOSS', 'MANUAL');
CREATE TYPE "MarketPriceSource" AS ENUM ('ADMIN', 'CUSTOMER');
CREATE TYPE "SupplierExchangeStatus" AS ENUM ('OPEN', 'DONE', 'CREDITED');

ALTER TABLE "Product" ADD COLUMN "priceKeptAtCost" DOUBLE PRECISION;

CREATE TABLE "PricingRule" (
  "id" TEXT NOT NULL,
  "brandId" TEXT,
  "productId" TEXT,
  "minMargin" DOUBLE PRECISION NOT NULL,
  "maxMargin" DOUBLE PRECISION NOT NULL,
  "marketDiscount" DOUBLE PRECISION,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "PricingRule_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "PricingRule_brandId_key" ON "PricingRule"("brandId");
CREATE UNIQUE INDEX "PricingRule_productId_key" ON "PricingRule"("productId");
ALTER TABLE "PricingRule" ADD CONSTRAINT "PricingRule_brandId_fkey" FOREIGN KEY ("brandId") REFERENCES "Brand"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "PricingRule" ADD CONSTRAINT "PricingRule_productId_fkey" FOREIGN KEY ("productId") REFERENCES "Product"("id") ON DELETE CASCADE ON UPDATE CASCADE;
-- Safe starting default so the alert list is not flooded before you set your own ranges:
-- warn when margin on cost is under 1.5% (or a loss), no "high margin" warnings (100%), MRP is the only price limit.
-- Set the real ranges per company in Admin > Pricing > Margin rules.
INSERT INTO "PricingRule" ("id", "minMargin", "maxMargin", "marketDiscount", "updatedAt") VALUES ('default', 1.5, 100, NULL, NOW());

CREATE TABLE "PriceChange" (
  "id" TEXT NOT NULL,
  "productId" TEXT NOT NULL,
  "oldPrice" DOUBLE PRECISION NOT NULL,
  "newPrice" DOUBLE PRECISION NOT NULL,
  "cost" DOUBLE PRECISION NOT NULL,
  "reason" "PriceChangeReason" NOT NULL,
  "actorId" TEXT,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "PriceChange_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "PriceChange_productId_createdAt_idx" ON "PriceChange"("productId", "createdAt");
ALTER TABLE "PriceChange" ADD CONSTRAINT "PriceChange_productId_fkey" FOREIGN KEY ("productId") REFERENCES "Product"("id") ON DELETE CASCADE ON UPDATE CASCADE;

CREATE TABLE "MarketPrice" (
  "id" TEXT NOT NULL,
  "productId" TEXT NOT NULL,
  "price" DOUBLE PRECISION NOT NULL,
  "source" "MarketPriceSource" NOT NULL,
  "seller" TEXT,
  "note" TEXT,
  "userId" TEXT,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "MarketPrice_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "MarketPrice_productId_createdAt_idx" ON "MarketPrice"("productId", "createdAt");
ALTER TABLE "MarketPrice" ADD CONSTRAINT "MarketPrice_productId_fkey" FOREIGN KEY ("productId") REFERENCES "Product"("id") ON DELETE CASCADE ON UPDATE CASCADE;

CREATE TABLE "SupplierExchange" (
  "id" TEXT NOT NULL,
  "offerId" TEXT NOT NULL,
  "vendorId" TEXT NOT NULL,
  "productId" TEXT NOT NULL,
  "quantity" INTEGER NOT NULL,
  "replacedQuantity" INTEGER NOT NULL DEFAULT 0,
  "rate" DECIMAL(12,2) NOT NULL,
  "status" "SupplierExchangeStatus" NOT NULL DEFAULT 'OPEN',
  "note" TEXT,
  "actorId" TEXT NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "closedAt" TIMESTAMP(3),
  CONSTRAINT "SupplierExchange_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "SupplierExchange_offerId_idx" ON "SupplierExchange"("offerId");
ALTER TABLE "SupplierExchange" ADD CONSTRAINT "SupplierExchange_offerId_fkey" FOREIGN KEY ("offerId") REFERENCES "SupplierOffer"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "SupplierEntry" ADD COLUMN "exchangeId" TEXT;
ALTER TABLE "SupplierEntry" ADD CONSTRAINT "SupplierEntry_exchangeId_fkey" FOREIGN KEY ("exchangeId") REFERENCES "SupplierExchange"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- Ledger safety rules, widened only for exchanges: boxes sent back are the ONLY entries allowed to be negative,
-- and then both quantity and amount must be negative and the entry must belong to an exchange.
ALTER TABLE "SupplierEntry" DROP CONSTRAINT "SupplierEntry_amount_check";
ALTER TABLE "SupplierEntry" DROP CONSTRAINT "SupplierEntry_check";
ALTER TABLE "SupplierEntry" ADD CONSTRAINT "SupplierEntry_amount_check"
  CHECK ("amount" > 0 OR ("exchangeId" IS NOT NULL AND "amount" < 0 AND "quantity" < 0));
ALTER TABLE "SupplierEntry" ADD CONSTRAINT "SupplierEntry_check"
  CHECK (("offerId" IS NULL AND "quantity" IS NULL AND "exchangeId" IS NULL)
      OR ("offerId" IS NOT NULL AND "quantity" IS NOT NULL AND ("quantity" > 0 OR "exchangeId" IS NOT NULL) AND "quantity" <> 0));
