-- Personal order offer is now taken after the order offer (both apply), so the order keeps it separately.
-- Older orders keep their invoice as it was (their personal offer, if any, is already in offerPercent).
ALTER TABLE "Order" ADD COLUMN "personalPercent" DOUBLE PRECISION NOT NULL DEFAULT 0;
ALTER TABLE "Order" ADD COLUMN "personalMinAmount" DOUBLE PRECISION;
