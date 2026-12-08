BEGIN;
-- DropForeignKey
ALTER TABLE "Purchase" DROP CONSTRAINT "Purchase_supplierId_fkey";

-- DropForeignKey
ALTER TABLE "ProcurementAssignment" DROP CONSTRAINT "ProcurementAssignment_supplierId_fkey";

-- CreateTable
CREATE TABLE "Vendor" (
    "id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "shopName" TEXT,
    "email" TEXT,
    "phone" TEXT,
    "legacyProfile" JSONB,

    CONSTRAINT "Vendor_pkey" PRIMARY KEY ("id")
);


-- Keep the same IDs so historical purchases and assignments still resolve.
INSERT INTO "Vendor" ("id","name","shopName","email","phone","legacyProfile")
SELECT u.id,u.name,u."shopName",u.email,u.phone,to_jsonb(u) - 'password'
FROM "User" u WHERE role = 'SUPPLIER' OR EXISTS
  (SELECT 1 FROM "Purchase" p WHERE p."supplierId" = u.id) OR EXISTS
  (SELECT 1 FROM "ProcurementAssignment" a WHERE a."supplierId" = u.id);

-- An anomalous supplier who also placed customer orders needs a manual identity decision.
-- The Order FK prevents deletion and rolls back this entire migration in that case.
DELETE FROM "User" WHERE role = 'SUPPLIER';
-- Pre-split NextAuth cookies and session token formats are retired.
DELETE FROM "Session";

CREATE TYPE "Role_new" AS ENUM ('ADMIN', 'SHOP_OWNER', 'DELIVERY_BOY');
ALTER TABLE "User" ALTER COLUMN "role" DROP DEFAULT;
ALTER TABLE "User" ALTER COLUMN "role" TYPE "Role_new" USING ("role"::text::"Role_new");
ALTER TYPE "Role" RENAME TO "Role_old";
ALTER TYPE "Role_new" RENAME TO "Role";
DROP TYPE "Role_old";
ALTER TABLE "User" ALTER COLUMN "role" SET DEFAULT 'SHOP_OWNER';
-- AddForeignKey
ALTER TABLE "Purchase" ADD CONSTRAINT "Purchase_supplierId_fkey" FOREIGN KEY ("supplierId") REFERENCES "Vendor"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ProcurementAssignment" ADD CONSTRAINT "ProcurementAssignment_supplierId_fkey" FOREIGN KEY ("supplierId") REFERENCES "Vendor"("id") ON DELETE RESTRICT ON UPDATE CASCADE;


COMMIT;
