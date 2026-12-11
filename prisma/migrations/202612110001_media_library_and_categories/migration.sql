-- New product categories found in the LargePharma product list
ALTER TYPE "ProductCategory" ADD VALUE IF NOT EXISTS 'EYE_DROPS' BEFORE 'OTHER';
ALTER TYPE "ProductCategory" ADD VALUE IF NOT EXISTS 'CONDOMS' BEFORE 'OTHER';
ALTER TYPE "ProductCategory" ADD VALUE IF NOT EXISTS 'SOAP_SHAMPOO' BEFORE 'OTHER';

-- Product description is no longer used. The column stays (nullable) so no existing data is lost.
ALTER TABLE "Product" ALTER COLUMN "description" DROP NOT NULL;

-- Media library
CREATE TABLE "MediaFolder" (
    "id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "parentId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "MediaFolder_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "Media" (
    "id" TEXT NOT NULL,
    "url" TEXT NOT NULL,
    "publicId" TEXT,
    "fileName" TEXT NOT NULL,
    "format" TEXT,
    "width" INTEGER,
    "height" INTEGER,
    "bytes" INTEGER,
    "folderId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "Media_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "MediaFolder_parentId_idx" ON "MediaFolder"("parentId");
CREATE UNIQUE INDEX "Media_url_key" ON "Media"("url");
CREATE UNIQUE INDEX "Media_publicId_key" ON "Media"("publicId");
CREATE INDEX "Media_folderId_createdAt_idx" ON "Media"("folderId", "createdAt");
CREATE INDEX "Media_fileName_idx" ON "Media"("fileName");

ALTER TABLE "MediaFolder" ADD CONSTRAINT "MediaFolder_parentId_fkey" FOREIGN KEY ("parentId") REFERENCES "MediaFolder"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "Media" ADD CONSTRAINT "Media_folderId_fkey" FOREIGN KEY ("folderId") REFERENCES "MediaFolder"("id") ON DELETE SET NULL ON UPDATE CASCADE;
