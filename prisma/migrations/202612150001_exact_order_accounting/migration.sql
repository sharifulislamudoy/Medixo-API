-- Exact order accounting: who caused each missing box, locked expected cost, break-even on procurement.

ALTER TYPE "StockMovementType" ADD VALUE IF NOT EXISTS 'SHORT';

ALTER TABLE "Order" ADD COLUMN "offerPercent" DOUBLE PRECISION NOT NULL DEFAULT 0;

ALTER TABLE "OrderItem"
  ADD COLUMN "costPrice" DOUBLE PRECISION,
  ADD COLUMN "shortQuantity" INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN "faultReturnQuantity" INTEGER NOT NULL DEFAULT 0;

ALTER TABLE "ProcurementItem"
  ADD COLUMN "breakEvenPrice" DOUBLE PRECISION,
  ADD COLUMN "expectedCost" DOUBLE PRECISION;

-- Orders that already got the 1% offer keep it.
UPDATE "Order" SET "offerPercent" = 1 WHERE "discountAmount" > 0;

-- Orders that are not finished yet: recalculate with the new rules.
--   gross  = every ordered box x price
--   billed = gross - missing - returned (old returns have no reason, so they count as the customer's)
--   offer  = 1% of billed, only if (gross - customer returns) > 4000
--   total  = billed - offer           (all money in paisa, rounded once)
WITH t AS (
  SELECT o.id,
         SUM(ROUND(i.price * 100)::bigint * i.quantity) AS gross,
         SUM(ROUND(i.price * 100)::bigint * i."returnedQuantity") AS cust_ret,
         SUM(ROUND(i.price * 100)::bigint * (i.quantity - i."missingQuantity" - i."returnedQuantity")) AS billed
  FROM "Order" o JOIN "OrderItem" i ON i."orderId" = o.id
  WHERE o.status IN ('PENDING', 'PROCESSING', 'SHIPPED')
  GROUP BY o.id
), d AS (
  SELECT t.id, t.gross, t.billed,
         CASE WHEN o."offerPercent" > 0 AND (t.gross - t.cust_ret) > 400000
              THEN ROUND(t.billed * o."offerPercent" / 100.0)::bigint ELSE 0 END AS disc
  FROM t JOIN "Order" o ON o.id = t.id
)
UPDATE "Order" o
SET "originalTotal" = d.gross / 100.0,
    "discountAmount" = d.disc / 100.0,
    "totalAmount" = (d.billed - d.disc) / 100.0
FROM d WHERE o.id = d.id;

-- Finished orders (DELIVERED / RETURNED / CANCELLED): the offer already given is kept as it was.
-- Total now means "amount the customer pays", so returned and missing boxes are taken out of it.
-- (Before, every screen subtracted them separately, and some forgot the missing ones.)
WITH t AS (
  SELECT o.id,
         SUM(ROUND(i.price * 100)::bigint * i.quantity) AS gross,
         SUM(ROUND(i.price * 100)::bigint * (i."missingQuantity" + i."returnedQuantity")) AS taken_out
  FROM "Order" o JOIN "OrderItem" i ON i."orderId" = o.id
  WHERE o.status IN ('DELIVERED', 'RETURNED', 'CANCELLED')
  GROUP BY o.id
)
UPDATE "Order" o
SET "originalTotal" = COALESCE(o."originalTotal", t.gross / 100.0),
    "totalAmount" = GREATEST(0, ROUND(o."totalAmount" * 100)::bigint - t.taken_out) / 100.0
FROM t WHERE o.id = t.id;
