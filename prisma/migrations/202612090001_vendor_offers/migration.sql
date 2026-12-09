-- AlterTable
ALTER TABLE "Procurement" ADD COLUMN     "expiresAt" TIMESTAMP(3),
ADD COLUMN     "publicKey" TEXT,
ADD COLUMN     "sourceOrderIds" TEXT[] DEFAULT ARRAY[]::TEXT[];

-- AlterTable
ALTER TABLE "ProcurementItem" ADD COLUMN     "currentRate" DECIMAL(12,2),
ADD COLUMN     "remaining" INTEGER,
ADD COLUMN     "snapshotName" TEXT,
ADD COLUMN     "snapshotSku" TEXT,
ADD COLUMN     "unit" TEXT NOT NULL DEFAULT 'box';

-- AlterTable
ALTER TABLE "Vendor" ADD COLUMN     "bidPhone" TEXT,
ADD COLUMN     "checkCount" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN     "nextSmsAt" TIMESTAMP(3),
ADD COLUMN     "otpWindow" TIMESTAMP(3),
ADD COLUMN     "smsCount" INTEGER NOT NULL DEFAULT 0;

-- CreateTable
CREATE TABLE "VendorSession" (
    "digest" TEXT NOT NULL,
    "vendorId" TEXT NOT NULL,
    "expiresAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "VendorSession_pkey" PRIMARY KEY ("digest")
);

-- CreateTable
CREATE TABLE "SupplierOffer" (
    "id" TEXT NOT NULL,
    "itemId" TEXT NOT NULL,
    "vendorId" TEXT NOT NULL,
    "vendorName" TEXT NOT NULL,
    "requestId" TEXT NOT NULL,
    "quantity" INTEGER NOT NULL,
    "rate" DECIMAL(12,2) NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "SupplierOffer_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "VendorSession_vendorId_idx" ON "VendorSession"("vendorId");

-- CreateIndex
CREATE INDEX "SupplierOffer_itemId_createdAt_idx" ON "SupplierOffer"("itemId", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "SupplierOffer_vendorId_requestId_key" ON "SupplierOffer"("vendorId", "requestId");

-- CreateIndex
CREATE UNIQUE INDEX "Procurement_publicKey_key" ON "Procurement"("publicKey");

-- CreateIndex
CREATE UNIQUE INDEX "Vendor_bidPhone_key" ON "Vendor"("bidPhone");

-- AddForeignKey
ALTER TABLE "VendorSession" ADD CONSTRAINT "VendorSession_vendorId_fkey" FOREIGN KEY ("vendorId") REFERENCES "Vendor"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SupplierOffer" ADD CONSTRAINT "SupplierOffer_itemId_fkey" FOREIGN KEY ("itemId") REFERENCES "ProcurementItem"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SupplierOffer" ADD CONSTRAINT "SupplierOffer_vendorId_fkey" FOREIGN KEY ("vendorId") REFERENCES "Vendor"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

