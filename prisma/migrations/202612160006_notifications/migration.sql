-- Customer notifications (order delivered → bell + review popup)
CREATE TYPE "NotificationType" AS ENUM ('ORDER_DELIVERED');

CREATE TABLE "Notification" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "type" "NotificationType" NOT NULL,
    "title" TEXT NOT NULL,
    "body" TEXT NOT NULL,
    "orderId" TEXT,
    "readAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "Notification_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "Notification_orderId_type_key" ON "Notification"("orderId", "type");
CREATE INDEX "Notification_userId_createdAt_idx" ON "Notification"("userId", "createdAt");

ALTER TABLE "Notification" ADD CONSTRAINT "Notification_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "Notification" ADD CONSTRAINT "Notification_orderId_fkey" FOREIGN KEY ("orderId") REFERENCES "Order"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- When the customer rated. Older reviews: best guess is the order's last change.
ALTER TABLE "Order" ADD COLUMN "reviewedAt" TIMESTAMP(3);
UPDATE "Order" SET "reviewedAt" = "updatedAt" WHERE "reviewRating" IS NOT NULL;

-- Orders delivered before this change: no old popups. Only orders delivered from now on ask for a review.
UPDATE "Order" SET "reviewShown" = true WHERE "status" = 'DELIVERED' AND "reviewShown" = false;
