-- Delivery slots: the shop picks a day and Morning / Evening. Older orders have no slot (NULL) and ship with either one.
CREATE TYPE "DeliverySlot" AS ENUM ('MORNING', 'EVENING');
ALTER TABLE "Order" ADD COLUMN "deliverySlot" "DeliverySlot", ADD COLUMN "buyingListedAt" TIMESTAMP(3);
ALTER TABLE "Procurement" ADD COLUMN "deliverySlot" "DeliverySlot", ADD COLUMN "deliveryDay" TIMESTAMP(3);

-- Orders already processed were counted on a buying list by the old rules: do not add them to an open list again.
UPDATE "Order" SET "buyingListedAt" = now() AT TIME ZONE 'UTC' WHERE status = 'PROCESSING';
