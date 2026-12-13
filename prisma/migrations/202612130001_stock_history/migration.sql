-- "In Stock" switch is retired: every product counts as in stock; only Status hides a product from customers.
UPDATE "Product" SET "availability" = true WHERE "availability" = false;

-- Stock history (ledger of every stock change)
CREATE TYPE "StockMovementType" AS ENUM ('OPENING', 'SELL', 'SELL_EDIT', 'SELL_CANCEL', 'SELL_RETURN', 'MISSING', 'PURCHASE', 'PURCHASE_EDIT', 'PURCHASE_DELETE', 'SUPPLIER_RECEIVE', 'ADJUSTMENT');

CREATE TABLE "StockMovement" (
    "id" TEXT NOT NULL,
    "productId" TEXT NOT NULL,
    "type" "StockMovementType" NOT NULL,
    "change" INTEGER NOT NULL,
    "balance" INTEGER NOT NULL,
    "reference" TEXT,
    "party" TEXT,
    "note" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "StockMovement_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "StockMovement_productId_createdAt_idx" ON "StockMovement"("productId", "createdAt");

ALTER TABLE "StockMovement" ADD CONSTRAINT "StockMovement_productId_fkey" FOREIGN KEY ("productId") REFERENCES "Product"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- Backfill history from what already happened: orders, returns, missing items, purchases, supplier receipts.
-- Whatever these records do not explain (stock typed in by hand, earlier imports) becomes one
-- "Opening" line before the first event, so every product's last balance equals its current stock.
CREATE TEMP TABLE _events AS
SELECT oi."productId", 'SELL'::"StockMovementType" AS type, -oi.quantity AS change, o."createdAt" AS at,
       o."invoiceNo" AS reference,
       CASE WHEN o."customerShopName" IS NOT NULL AND o."customerShopName" <> '' THEN o."customerName" || ' - ' || o."customerShopName" ELSE o."customerName" END AS party,
       NULL::text AS note, 1 AS ord
FROM "OrderItem" oi JOIN "Order" o ON o.id = oi."orderId"
WHERE o.status <> 'CANCELLED' AND oi.quantity <> 0
UNION ALL
SELECT oi."productId", 'SELL_RETURN', oi."returnedQuantity", o."updatedAt", o."invoiceNo",
       CASE WHEN o."customerShopName" IS NOT NULL AND o."customerShopName" <> '' THEN o."customerName" || ' - ' || o."customerShopName" ELSE o."customerName" END,
       NULL, 2
FROM "OrderItem" oi JOIN "Order" o ON o.id = oi."orderId"
WHERE o.status <> 'CANCELLED' AND oi."returnedQuantity" > 0
UNION ALL
SELECT oi."productId", 'MISSING', oi."missingQuantity", o."updatedAt", o."invoiceNo",
       CASE WHEN o."customerShopName" IS NOT NULL AND o."customerShopName" <> '' THEN o."customerName" || ' - ' || o."customerShopName" ELSE o."customerName" END,
       'Missing at delivery', 3
FROM "OrderItem" oi JOIN "Order" o ON o.id = oi."orderId"
WHERE o.status <> 'CANCELLED' AND oi."missingQuantity" > 0
UNION ALL
SELECT pi."productId", 'PURCHASE', pi.quantity, p."createdAt", p."purchaseNo", v.name, NULL, 4
FROM "PurchaseItem" pi JOIN "Purchase" p ON p.id = pi."purchaseId" LEFT JOIN "Vendor" v ON v.id = p."supplierId"
WHERE pi.quantity <> 0
UNION ALL
SELECT pri."productId", 'SUPPLIER_RECEIVE', se.quantity, se."createdAt", pr."prNumber", so."vendorName", NULL, 5
FROM "SupplierEntry" se
JOIN "SupplierOffer" so ON so.id = se."offerId"
JOIN "ProcurementItem" pri ON pri.id = so."itemId"
JOIN "Procurement" pr ON pr.id = pri."procurementId"
WHERE se."offerId" IS NOT NULL AND se.quantity IS NOT NULL AND se.quantity <> 0;

INSERT INTO _events ("productId", type, change, at, reference, party, note, ord)
SELECT p.id, 'OPENING', COALESCE(s.quantity, 0) - COALESCE(e.total, 0),
       COALESCE(e.first_at - interval '1 second', p."createdAt"), NULL, NULL,
       'Opening balance (stock before history started)', 0
FROM "Product" p
LEFT JOIN "Stock" s ON s."productId" = p.id
LEFT JOIN (SELECT "productId", SUM(change) AS total, MIN(at) AS first_at FROM _events GROUP BY "productId") e ON e."productId" = p.id
WHERE COALESCE(s.quantity, 0) - COALESCE(e.total, 0) <> 0;

INSERT INTO "StockMovement" ("id", "productId", "type", "change", "balance", "reference", "party", "note", "createdAt")
SELECT 'sm_' || md5(random()::text || clock_timestamp()::text || e."productId" || e.ord::text),
       e."productId", e.type, e.change,
       SUM(e.change) OVER (PARTITION BY e."productId" ORDER BY e.at, e.ord, e.reference ROWS UNBOUNDED PRECEDING),
       e.reference, e.party, e.note, e.at
FROM _events e;

DROP TABLE _events;
