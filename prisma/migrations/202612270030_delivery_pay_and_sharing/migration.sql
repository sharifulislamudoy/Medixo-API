-- Delivery men: monthly target and % above it, and single deliveries given to another delivery man.
-- New tables only; nothing existing changes.
-- CreateTable
CREATE TABLE "OrderRider" (
    "orderId" TEXT NOT NULL,
    "riderId" TEXT NOT NULL,
    "assignedById" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "OrderRider_pkey" PRIMARY KEY ("orderId")
);

-- CreateTable
CREATE TABLE "DeliveryPay" (
    "id" TEXT NOT NULL,
    "riderId" TEXT NOT NULL,
    "month" TEXT NOT NULL,
    "target" DOUBLE PRECISION NOT NULL,
    "percent" DOUBLE PRECISION NOT NULL,
    "updatedById" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "DeliveryPay_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "OrderRider_riderId_idx" ON "OrderRider"("riderId");

-- CreateIndex
CREATE UNIQUE INDEX "DeliveryPay_riderId_month_key" ON "DeliveryPay"("riderId", "month");

-- AddForeignKey
ALTER TABLE "OrderRider" ADD CONSTRAINT "OrderRider_orderId_fkey" FOREIGN KEY ("orderId") REFERENCES "Order"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "OrderRider" ADD CONSTRAINT "OrderRider_riderId_fkey" FOREIGN KEY ("riderId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "DeliveryPay" ADD CONSTRAINT "DeliveryPay_riderId_fkey" FOREIGN KEY ("riderId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

