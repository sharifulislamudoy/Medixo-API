-- The most boxes of a product one shop can order at a time (all its undelivered orders together). 5 for every product to start with.
ALTER TABLE "Product" ADD COLUMN "orderLimit" INTEGER NOT NULL DEFAULT 5;
