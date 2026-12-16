-- Offers set by the admin, customer payments (due), monthly offer

-- 1. Settings (one row)
CREATE TABLE "AppSettings" (
    "id" TEXT NOT NULL DEFAULT 'default',
    "orderOfferMin" DOUBLE PRECISION NOT NULL DEFAULT 4000,
    "orderOfferPercent" DOUBLE PRECISION NOT NULL DEFAULT 1,
    "monthlyOfferEnabled" BOOLEAN NOT NULL DEFAULT false,
    "monthlyOfferMin" DOUBLE PRECISION NOT NULL DEFAULT 100000,
    "monthlyOfferPercent" DOUBLE PRECISION NOT NULL DEFAULT 1,
    "inactiveAfterDays" INTEGER NOT NULL DEFAULT 14,
    "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "AppSettings_pkey" PRIMARY KEY ("id")
);
INSERT INTO "AppSettings" ("id") VALUES ('default') ON CONFLICT DO NOTHING;

-- 2. Offer terms kept on each order
ALTER TABLE "Order" ADD COLUMN "offerMinAmount" DOUBLE PRECISION;
ALTER TABLE "Order" ADD COLUMN "bonusPercent" DOUBLE PRECISION NOT NULL DEFAULT 0;

-- 3. Payments
CREATE TYPE "PaymentMethod" AS ENUM ('CASH', 'BANK', 'OPENING');
CREATE TABLE "Payment" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "amount" DOUBLE PRECISION NOT NULL,
    "method" "PaymentMethod" NOT NULL,
    "orderId" TEXT,
    "collectedById" TEXT,
    "note" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "Payment_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "Payment_amount_positive" CHECK ("amount" > 0)
);
CREATE INDEX "Payment_userId_createdAt_idx" ON "Payment"("userId", "createdAt");
CREATE INDEX "Payment_collectedById_createdAt_idx" ON "Payment"("collectedById", "createdAt");
ALTER TABLE "Payment" ADD CONSTRAINT "Payment_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "Payment" ADD CONSTRAINT "Payment_orderId_fkey" FOREIGN KEY ("orderId") REFERENCES "Order"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- 4. Orders already marked PAID: their money was received before this system, record it once
INSERT INTO "Payment" ("id", "userId", "amount", "method", "orderId", "note", "createdAt")
SELECT 'open_' || o."id", o."userId", ROUND(o."totalAmount"::numeric, 2)::float8, 'OPENING', o."id",
       'Marked paid before payment tracking', o."updatedAt"
FROM "Order" o
WHERE o."status" = 'DELIVERED' AND o."paymentStatus" = 'PAID' AND o."totalAmount" > 0;

-- 5. Every order's paid / due label from the payments, oldest delivered order first (same rule as the app)
WITH paid AS (
  SELECT "userId", ROUND(SUM("amount")::numeric, 2) AS p FROM "Payment" GROUP BY "userId"
), d AS (
  SELECT o."id", o."userId", ROUND(o."totalAmount"::numeric, 2) AS t,
         SUM(ROUND(o."totalAmount"::numeric, 2)) OVER (PARTITION BY o."userId" ORDER BY o."orderDate", o."createdAt", o."id") AS cum
  FROM "Order" o WHERE o."status" = 'DELIVERED'
)
UPDATE "Order" o
SET "paymentStatus" = (CASE
  WHEN d.t <= 0 OR COALESCE(paid.p, 0) >= d.cum THEN 'PAID'
  WHEN COALESCE(paid.p, 0) > d.cum - d.t THEN 'PARTIAL_PAID'
  ELSE 'DUE' END)::"PaymentStatus"
FROM d LEFT JOIN paid ON paid."userId" = d."userId"
WHERE o."id" = d."id";

UPDATE "Order" SET "paymentStatus" = 'DUE' WHERE "status" <> 'DELIVERED' AND "paymentStatus" <> 'DUE';
