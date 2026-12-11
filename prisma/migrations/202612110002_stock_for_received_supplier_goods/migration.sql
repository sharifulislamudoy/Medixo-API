-- One-time fix: supplier receipts confirmed before this release did not add to stock.
-- Adds every quantity already received through supplier offers to the product's stock.
-- Prisma runs a migration only once per database, so this is never applied twice.
INSERT INTO "Stock" ("id", "productId", "quantity", "createdAt", "updatedAt")
SELECT 'stk_' || md5(random()::text || pi."productId"), pi."productId", 0, now(), now()
FROM "SupplierEntry" se
JOIN "SupplierOffer" so ON so.id = se."offerId"
JOIN "ProcurementItem" pi ON pi.id = so."itemId"
WHERE se."offerId" IS NOT NULL AND se.quantity IS NOT NULL
GROUP BY pi."productId"
ON CONFLICT ("productId") DO NOTHING;

UPDATE "Stock" s
SET "quantity" = s."quantity" + r.received, "updatedAt" = now()
FROM (
  SELECT pi."productId", SUM(se.quantity)::int AS received
  FROM "SupplierEntry" se
  JOIN "SupplierOffer" so ON so.id = se."offerId"
  JOIN "ProcurementItem" pi ON pi.id = so."itemId"
  WHERE se."offerId" IS NOT NULL AND se.quantity IS NOT NULL
  GROUP BY pi."productId"
) r
WHERE s."productId" = r."productId";
