-- Orders placed by an admin for a shop; lines whose old price the admin chose to keep after a price change
ALTER TABLE "Order" ADD COLUMN "createdById" TEXT;
ALTER TABLE "OrderItem" ADD COLUMN "priceKeptFor" DOUBLE PRECISION;
