-- Customer home page: settings of the built-in sections, and manufacturer logos. New tables only.
CREATE TABLE "HomeBlock" (
  "key" TEXT NOT NULL,
  "isVisible" BOOLEAN NOT NULL DEFAULT true,
  "mode" TEXT NOT NULL DEFAULT 'AUTO',
  "minDiscount" DOUBLE PRECISION,
  "productIds" TEXT[] DEFAULT ARRAY[]::TEXT[],
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "HomeBlock_pkey" PRIMARY KEY ("key")
);

CREATE TABLE "BrandLogo" (
  "brandId" TEXT NOT NULL,
  "url" TEXT NOT NULL,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "BrandLogo_pkey" PRIMARY KEY ("brandId")
);
ALTER TABLE "BrandLogo" ADD CONSTRAINT "BrandLogo_brandId_fkey" FOREIGN KEY ("brandId") REFERENCES "Brand"("id") ON DELETE CASCADE ON UPDATE CASCADE;
