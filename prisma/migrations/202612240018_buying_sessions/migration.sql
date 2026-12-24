-- One buying list at a time, on one supplier link; cheapest rate wins.
ALTER TABLE "Procurement" ADD COLUMN "state" TEXT NOT NULL DEFAULT 'CLOSED';
ALTER TABLE "Procurement" ADD COLUMN "opensAt" TIMESTAMP(3);
ALTER TABLE "Procurement" ADD COLUMN "closedAt" TIMESTAMP(3);
ALTER TABLE "SupplierOffer" ADD COLUMN "allocated" INTEGER NOT NULL DEFAULT 0;
ALTER TABLE "SupplierOffer" ADD COLUMN "shortQuantity" INTEGER NOT NULL DEFAULT 0;

-- earlier boards: what a supplier claimed was what he won
UPDATE "SupplierOffer" SET "allocated" = "quantity";
UPDATE "Procurement" SET "opensAt" = "createdAt";
-- a board still open stays open (only the newest one); everything else is closed
UPDATE "Procurement" SET "state" = 'OPEN'
WHERE id = (SELECT id FROM "Procurement" WHERE "status" = true AND "expiresAt" > now() AND "publicKey" IS NOT NULL ORDER BY "createdAt" DESC LIMIT 1);
UPDATE "Procurement" SET "status" = false, "closedAt" = COALESCE("expiresAt", "updatedAt") WHERE "state" = 'CLOSED';
-- earlier boards: boxes that never arrived are recorded as short, so they are not waited for
UPDATE "SupplierOffer" o SET "shortQuantity" = GREATEST(0, o."allocated" - COALESCE((SELECT SUM(e."quantity") FROM "SupplierEntry" e WHERE e."offerId" = o.id AND e."exchangeId" IS NULL), 0))
WHERE o."itemId" IN (SELECT i.id FROM "ProcurementItem" i JOIN "Procurement" p ON p.id = i."procurementId" WHERE p."state" = 'CLOSED');
