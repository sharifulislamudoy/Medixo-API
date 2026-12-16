-- Dues: who wrote a payment down, and when an order was delivered

-- Empty = the delivery man recorded it at the door; set = an admin recorded it (bank, office, or cash a delivery man brought)
ALTER TABLE "Payment" ADD COLUMN "recordedById" TEXT;
CREATE INDEX "Payment_orderId_idx" ON "Payment"("orderId");

-- Payments the admin already recorded before this change
UPDATE "Payment" p SET "recordedById" = p."collectedById"
FROM "User" u WHERE u."id" = p."collectedById" AND u."role" = 'ADMIN';

ALTER TABLE "Order" ADD COLUMN "deliveredAt" TIMESTAMP(3);
-- Older deliveries: best guess is the order's last change
UPDATE "Order" SET "deliveredAt" = "updatedAt" WHERE "status" = 'DELIVERED';
