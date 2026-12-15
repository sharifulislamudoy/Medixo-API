-- Product image health: missing, placeholder (stand-in) or broken links are found automatically.
CREATE TYPE "ImageStatus" AS ENUM ('UNCHECKED', 'OK', 'MISSING', 'PLACEHOLDER', 'BROKEN');
ALTER TABLE "Product"
  ADD COLUMN "imageStatus" "ImageStatus" NOT NULL DEFAULT 'UNCHECKED',
  ADD COLUMN "imageCheckedAt" TIMESTAMP(3),
  ADD COLUMN "imageError" TEXT;
CREATE INDEX "Product_imageStatus_idx" ON "Product"("imageStatus");
-- Empty images and the logo stand-in are known right away; real links are checked by the app.
UPDATE "Product" SET "imageStatus" = 'MISSING', "imageCheckedAt" = NOW() WHERE COALESCE(TRIM("image"), '') = '';
UPDATE "Product" SET "imageStatus" = 'PLACEHOLDER', "imageCheckedAt" = NOW()
  WHERE "imageStatus" = 'UNCHECKED' AND ("image" LIKE '/%' OR "image" ILIKE '%placeholder%');
