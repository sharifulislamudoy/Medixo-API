-- Base salary per delivery man. New column with a default: rows already saved keep the 6000 taka used so far.
-- AlterTable
ALTER TABLE "DeliveryPay" ADD COLUMN "baseSalary" DOUBLE PRECISION NOT NULL DEFAULT 6000;
