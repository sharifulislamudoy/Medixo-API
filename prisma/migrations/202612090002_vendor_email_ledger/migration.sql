-- Existing phone-verified devices must enroll once using the vendor's approved email.
UPDATE "Vendor" SET "phone" = "bidPhone" WHERE nullif(trim("phone"), '') IS NULL AND "bidPhone" IS NOT NULL;
ALTER TABLE "Vendor" DROP COLUMN "bidPhone",
  ADD COLUMN "bidEmail" TEXT, ADD COLUMN "address" TEXT, ADD COLUMN "bankName" TEXT,
  ADD COLUMN "accountName" TEXT, ADD COLUMN "accountNumber" TEXT,
  ADD COLUMN "otpHash" TEXT, ADD COLUMN "otpNonce" TEXT, ADD COLUMN "otpExpires" TIMESTAMP(3);
ALTER TABLE "Vendor" RENAME COLUMN "nextSmsAt" TO "nextMailAt";
ALTER TABLE "Vendor" RENAME COLUMN "smsCount" TO "mailCount";
DELETE FROM "VendorSession";
CREATE UNIQUE INDEX "Vendor_bidEmail_key" ON "Vendor"("bidEmail");
CREATE TABLE "SupplierEntry" (
  "id" TEXT PRIMARY KEY,
  "vendorId" TEXT NOT NULL REFERENCES "Vendor"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  "offerId" TEXT REFERENCES "SupplierOffer"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  "quantity" INTEGER,
  "amount" DECIMAL(24,2) NOT NULL CHECK ("amount" > 0),
  "note" TEXT, "actorId" TEXT NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CHECK (("offerId" IS NULL AND "quantity" IS NULL) OR ("offerId" IS NOT NULL AND "quantity" IS NOT NULL AND "quantity" > 0))
);
CREATE INDEX "SupplierEntry_vendorId_createdAt_idx" ON "SupplierEntry"("vendorId","createdAt");
CREATE INDEX "SupplierEntry_offerId_idx" ON "SupplierEntry"("offerId");
