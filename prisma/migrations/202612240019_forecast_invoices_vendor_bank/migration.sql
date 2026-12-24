-- Forecast (extra boxes a supplier can give), extra offers, vendor bank details.
ALTER TABLE "SupplierOffer" ADD COLUMN "extra" BOOLEAN NOT NULL DEFAULT false;

CREATE TABLE "SupplierForecast" (
  "id" TEXT NOT NULL,
  "itemId" TEXT NOT NULL,
  "vendorId" TEXT NOT NULL,
  "vendorName" TEXT NOT NULL,
  "quantity" INTEGER NOT NULL,
  "rate" DECIMAL(12,2) NOT NULL,
  "status" TEXT NOT NULL DEFAULT 'PENDING',
  "acceptedQuantity" INTEGER NOT NULL DEFAULT 0,
  "offerId" TEXT,
  "decidedAt" TIMESTAMP(3),
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "SupplierForecast_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "SupplierForecast_offerId_key" ON "SupplierForecast"("offerId");
CREATE UNIQUE INDEX "SupplierForecast_itemId_vendorId_key" ON "SupplierForecast"("itemId", "vendorId");
ALTER TABLE "SupplierForecast" ADD CONSTRAINT "SupplierForecast_itemId_fkey" FOREIGN KEY ("itemId") REFERENCES "ProcurementItem"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "SupplierForecast" ADD CONSTRAINT "SupplierForecast_vendorId_fkey" FOREIGN KEY ("vendorId") REFERENCES "Vendor"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "SupplierForecast" ADD CONSTRAINT "SupplierForecast_offerId_fkey" FOREIGN KEY ("offerId") REFERENCES "SupplierOffer"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "Vendor" ADD COLUMN "bankBranch" TEXT;
ALTER TABLE "Vendor" ADD COLUMN "routingNumber" TEXT;
ALTER TABLE "Vendor" ADD COLUMN "mobileBankingType" TEXT;
ALTER TABLE "Vendor" ADD COLUMN "mobileBankingNumber" TEXT;
ALTER TABLE "Vendor" ADD COLUMN "notes" TEXT;
