-- Duplicate-order check before processing, minimum delivery amount before dispatch

ALTER TABLE "AppSettings" ADD COLUMN "minDeliveryAmount" DOUBLE PRECISION NOT NULL DEFAULT 500;

ALTER TABLE "Order"
  ADD COLUMN "statusNote" TEXT,
  ADD COLUMN "duplicateReviewed" BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN "smallOrderApproved" BOOLEAN NOT NULL DEFAULT false;

-- orders already past processing were never meant to be checked again
UPDATE "Order" SET "duplicateReviewed" = true WHERE status <> 'PENDING';
UPDATE "Order" SET "smallOrderApproved" = true WHERE status IN ('SHIPPED', 'DELIVERED', 'RETURNED');
