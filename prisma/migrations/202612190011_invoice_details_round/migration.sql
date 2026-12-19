-- Company details on the invoice (editable in Admin > Invoice details) + whole-taka payable amounts

ALTER TABLE "AppSettings"
  ALTER COLUMN "invoiceAddress" SET DEFAULT '747, East Jurain, Dhaka 1204',
  ALTER COLUMN "invoicePhone" SET DEFAULT '019953222033',
  ALTER COLUMN "invoiceEmail" SET DEFAULT 'office.medixo@gmail.com',
  ADD COLUMN "invoiceWebsite" TEXT NOT NULL DEFAULT 'https://medixo.vercel.app';

-- fill the company details where nothing was entered yet
UPDATE "AppSettings" SET "invoiceAddress" = '747, East Jurain, Dhaka 1204' WHERE "invoiceAddress" = '';
UPDATE "AppSettings" SET "invoicePhone" = '019953222033' WHERE "invoicePhone" = '';
UPDATE "AppSettings" SET "invoiceEmail" = 'office.medixo@gmail.com' WHERE "invoiceEmail" = '';

-- Payable amounts are whole taka now (50 paisa or more up, less down): round the saved order totals the same way
UPDATE "Order" SET "totalAmount" = FLOOR(ROUND(("totalAmount" * 100)::numeric) / 100 + 0.5)
WHERE ROUND(("totalAmount" * 100)::numeric) % 100 <> 0;

-- Invoice dates: when the last merged order was placed, and when it was dispatched
ALTER TABLE "Order" ADD COLUMN "lastOrderedAt" TIMESTAMP(3), ADD COLUMN "shippedAt" TIMESTAMP(3);

-- "Dispatched" = the moment an order becomes SHIPPED, whichever screen does it
CREATE OR REPLACE FUNCTION medixo_order_shipped_at() RETURNS trigger AS $$
BEGIN
  IF NEW.status = 'SHIPPED' AND (TG_OP = 'INSERT' OR OLD.status IS DISTINCT FROM 'SHIPPED') THEN
    NEW."shippedAt" := now() AT TIME ZONE 'UTC';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER "Order_shippedAt" BEFORE INSERT OR UPDATE OF status ON "Order"
FOR EACH ROW EXECUTE FUNCTION medixo_order_shipped_at();

-- orders already out or delivered: best known dispatch time
UPDATE "Order" SET "shippedAt" = COALESCE("deliveredAt", "updatedAt") WHERE status IN ('SHIPPED', 'DELIVERED', 'RETURNED') AND "shippedAt" IS NULL;
