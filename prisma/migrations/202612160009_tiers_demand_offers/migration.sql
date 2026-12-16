-- Customer tiers (rules), personal offers, product extra discount

ALTER TABLE "AppSettings"
  ADD COLUMN "tierTarget" DOUBLE PRECISION NOT NULL DEFAULT 100000,
  ADD COLUMN "tierDailyMin" DOUBLE PRECISION NOT NULL DEFAULT 500,
  ADD COLUMN "tierGoldNearPercent" DOUBLE PRECISION NOT NULL DEFAULT 80,
  ADD COLUMN "tierSilverMinDays" INTEGER NOT NULL DEFAULT 4;

ALTER TABLE "OrderItem" ADD COLUMN "extraDiscountPercent" DOUBLE PRECISION NOT NULL DEFAULT 0;
ALTER TABLE "Order" ADD COLUMN "personalOfferIds" TEXT[] DEFAULT ARRAY[]::TEXT[];

CREATE TYPE "CustomerOfferKind" AS ENUM ('ORDER', 'PRODUCT');

CREATE TABLE "CustomerOffer" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "kind" "CustomerOfferKind" NOT NULL,
    "percent" DOUBLE PRECISION NOT NULL,
    "minAmount" DOUBLE PRECISION,
    "productIds" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "startsAt" TIMESTAMP(3) NOT NULL,
    "endsAt" TIMESTAMP(3) NOT NULL,
    "oneTime" BOOLEAN NOT NULL DEFAULT false,
    "usedAt" TIMESTAMP(3),
    "cancelledAt" TIMESTAMP(3),
    "note" TEXT,
    "createdById" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "CustomerOffer_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "CustomerOffer_percent_check" CHECK ("percent" > 0 AND "percent" <= 50),
    CONSTRAINT "CustomerOffer_window_check" CHECK ("endsAt" > "startsAt")
);
CREATE INDEX "CustomerOffer_userId_endsAt_idx" ON "CustomerOffer"("userId", "endsAt");
ALTER TABLE "CustomerOffer" ADD CONSTRAINT "CustomerOffer_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
