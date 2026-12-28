// src/lib/last-costs.ts: what we really paid per box in the latest buys of a product, newest first.
//
// Both ways of buying count: manual purchase slips, and boxes received from suppliers through
// procurement (one buy per supplier offer, even when the boxes came in parts; exchanges are not buys).
// Buys are ordered by their day in Dhaka, then by when they were entered.
// Example: bought at 430, then at 420 → [420, 430]. After a new buy at 410 → [410, 420].
import { Prisma } from "@prisma/client";
import { prisma } from "./prisma";

export type LastCost = { cost: number; date: string; supplier: string | null };

/** How many earlier costs the purchase form shows */
const SHOWN = 2;

/**
 * Latest costs of each product. Products never bought are not in the result.
 * @param beforePurchaseId only buys made before this purchase (for editing an older slip)
 */
export async function lastCosts(productIds: string[], beforePurchaseId?: string): Promise<Record<string, LastCost[]>> {
  if (!productIds.length) return {};
  const ids = Prisma.join([...new Set(productIds)]);
  const before = beforePurchaseId
    ? Prisma.sql`WHERE (b.day, b.entered, b.id) < (
        SELECT (p."purchaseDate" AT TIME ZONE 'UTC' AT TIME ZONE 'Asia/Dhaka')::date, p."createdAt", p.id
        FROM "Purchase" p WHERE p.id = ${beforePurchaseId})`
    : Prisma.empty;
  const rows = await prisma.$queryRaw<{ productId: string; cost: number; day: string; supplier: string | null }[]>`
    WITH buys AS (
      SELECT i."productId", i."costPrice"::float8 AS cost, p.id, p."createdAt" AS entered,
             (p."purchaseDate" AT TIME ZONE 'UTC' AT TIME ZONE 'Asia/Dhaka')::date AS day,
             COALESCE(NULLIF(v."shopName", ''), v.name) AS supplier
      FROM "PurchaseItem" i
      JOIN "Purchase" p ON p.id = i."purchaseId"
      JOIN "Vendor" v ON v.id = p."supplierId"
      WHERE i."productId" IN (${ids})
      UNION ALL
      SELECT pi."productId", o.rate::float8, o.id, MAX(e."createdAt"),
             (MAX(e."createdAt") AT TIME ZONE 'UTC' AT TIME ZONE 'Asia/Dhaka')::date,
             o."vendorName"
      FROM "SupplierEntry" e
      JOIN "SupplierOffer" o ON o.id = e."offerId"
      JOIN "ProcurementItem" pi ON pi.id = o."itemId"
      WHERE pi."productId" IN (${ids}) AND e."exchangeId" IS NULL AND e.quantity > 0
      GROUP BY pi."productId", o.id
    ), ranked AS (
      SELECT b.*, ROW_NUMBER() OVER (PARTITION BY b."productId" ORDER BY b.day DESC, b.entered DESC, b.id DESC) AS n
      FROM buys b ${before}
    )
    SELECT "productId", cost, to_char(day, 'YYYY-MM-DD') AS day, supplier
    FROM ranked WHERE n <= ${SHOWN} ORDER BY "productId", n`;
  const result: Record<string, LastCost[]> = {};
  for (const r of rows) (result[r.productId] ??= []).push({ cost: r.cost, date: r.day, supplier: r.supplier });
  return result;
}
