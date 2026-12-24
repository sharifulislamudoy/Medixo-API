-- Moving average buying cost, fixed on each order line at delivery.
--   Product.avgCost            moving average buying cost per box (updated by the app on every buy)
--   OrderItem.unitCost         buying cost per box, fixed when the order is delivered (trigger below)
--   OrderItem.unitCostEstimated  no buying record at that time: the product's saved cost price was used

ALTER TABLE "Product" ADD COLUMN "avgCost" DOUBLE PRECISION;
ALTER TABLE "OrderItem" ADD COLUMN "unitCost" DOUBLE PRECISION;
ALTER TABLE "OrderItem" ADD COLUMN "unitCostEstimated" BOOLEAN NOT NULL DEFAULT false;

-- every buy with a price: supplier receipts (procurement, exchanges in and out) and manual purchases
CREATE TEMP TABLE medixo_buys AS
  SELECT pi."productId" AS pid, e."createdAt" AS at, e.quantity::float8 AS qty, e.amount::float8 AS amount
  FROM "SupplierEntry" e
  JOIN "SupplierOffer" o ON o.id = e."offerId"
  JOIN "ProcurementItem" pi ON pi.id = o."itemId"
  WHERE e.quantity IS NOT NULL
  UNION ALL
  SELECT it."productId", p."purchaseDate", it.quantity::float8, (it.quantity * it."costPrice")::float8
  FROM "PurchaseItem" it JOIN "Purchase" p ON p.id = it."purchaseId";
CREATE INDEX ON medixo_buys (pid, at);

-- Starting average of each product: what we paid in the last 90 days (else everything we ever paid).
UPDATE "Product" p SET "avgCost" = x.avg
FROM (
  SELECT pid,
    COALESCE(
      NULLIF(SUM(amount) FILTER (WHERE at >= now() - interval '90 days'), 0) / NULLIF(SUM(qty) FILTER (WHERE at >= now() - interval '90 days'), 0),
      NULLIF(SUM(amount), 0) / NULLIF(SUM(qty), 0)
    ) AS avg
  FROM medixo_buys GROUP BY pid
) x
WHERE x.pid = p.id AND x.avg IS NOT NULL AND x.avg > 0;

-- Lines of orders already delivered / returned: the average paid in the 90 days before that delivery
-- (else everything bought before it), so past profit is fixed now and does not move any more.
UPDATE "OrderItem" i SET "unitCost" = c.cost, "unitCostEstimated" = c.estimated
FROM (
  SELECT i2.id,
    COALESCE(r.avg90, r.avgAll, i2."costPrice", p."costPrice", 0) AS cost,
    (r.avg90 IS NULL AND r.avgAll IS NULL) AS estimated
  FROM "OrderItem" i2
  JOIN "Order" o ON o.id = i2."orderId"
  JOIN "Product" p ON p.id = i2."productId"
  CROSS JOIN LATERAL (
    SELECT
      NULLIF(SUM(b.amount) FILTER (WHERE b.at >= COALESCE(o."deliveredAt", o."updatedAt") - interval '90 days'), 0)
        / NULLIF(SUM(b.qty) FILTER (WHERE b.at >= COALESCE(o."deliveredAt", o."updatedAt") - interval '90 days'), 0) AS avg90,
      NULLIF(SUM(b.amount), 0) / NULLIF(SUM(b.qty), 0) AS avgAll
    FROM medixo_buys b
    WHERE b.pid = i2."productId" AND b.at < COALESCE(o."deliveredAt", o."updatedAt")
  ) r
  WHERE o.status IN ('DELIVERED', 'RETURNED')
) c
WHERE c.id = i.id;

DROP TABLE medixo_buys;

-- When an order becomes DELIVERED or RETURNED, each line takes the product's average cost at that moment.
-- If the order is moved back (e.g. DELIVERED → SHIPPED by mistake), the cost is cleared and taken again later.
CREATE OR REPLACE FUNCTION medixo_order_unit_cost() RETURNS trigger AS $$
BEGIN
  IF NEW.status IN ('DELIVERED', 'RETURNED') AND (TG_OP = 'INSERT' OR OLD.status NOT IN ('DELIVERED', 'RETURNED')) THEN
    UPDATE "OrderItem" i
    SET "unitCost" = COALESCE(p."avgCost", NULLIF(p."costPrice", 0), i."costPrice", 0),
        "unitCostEstimated" = (p."avgCost" IS NULL)
    FROM "Product" p
    WHERE i."orderId" = NEW.id AND p.id = i."productId" AND i."unitCost" IS NULL;
  ELSIF TG_OP = 'UPDATE' AND OLD.status IN ('DELIVERED', 'RETURNED') AND NEW.status NOT IN ('DELIVERED', 'RETURNED') THEN
    UPDATE "OrderItem" SET "unitCost" = NULL, "unitCostEstimated" = false WHERE "orderId" = NEW.id;
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER "OrderItem_unitCost" AFTER INSERT OR UPDATE OF status ON "Order"
FOR EACH ROW EXECUTE FUNCTION medixo_order_unit_cost();
