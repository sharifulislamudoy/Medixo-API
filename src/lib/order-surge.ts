// Is a product being ordered abnormally much today (Dhaka day)? Two checks, run after every order:
//
//   SHOP  one shop took far more than shops normally take in a day
//           usual = what 9 out of 10 shop-days stay within, last 60 days
//           alert from 3 × usual (usual 10 → 30), never below 20 boxes, and for a shop that
//           regularly buys big: not below 2 × its own middle day
//   ALL   many shops together (3 or more) took far more than on a normal day
//           usual = average boxes per open day, last 30 days
//           alert from 3 × usual, never below 50 boxes nor below 1.5 × a busy day
//
// Too little history → the fixed numbers below. An alert is sent when the line is crossed and again
// each time the amount doubles, not on every order after it. That is worked out from the orders
// themselves (before / after this one), so nothing is stored.
import { Prisma } from "@prisma/client";
import { prisma } from "./prisma";
import { dhakaDayStart } from "./dhaka-time";

const DAY = 864e5;
const SHOP = { times: 3, min: 20, noHistory: 30, days: 60, needSamples: 5, ownTimes: 2, ownNeedDays: 3 };
const ALL = { times: 3, busyTimes: 1.5, min: 50, noHistory: 100, days: 30, needOpenDays: 7, shops: 3 };

export type Surge = { kind: "SHOP" | "ALL"; product: string; today: number; shops: number; usual: number | null };

/** 0 = normal, 1 = over the limit, 2 = twice the limit, 3 = four times … */
const level = (amount: number, limit: number) => (amount < limit ? 0 : Math.floor(Math.log2(amount / limit)) + 1);

/** `added` = boxes ordered just now, already saved in invoice `invoiceNo` of this shop */
export async function findSurges(userId: string, invoiceNo: string, added: { productId: string; quantity: number }[], now = new Date()): Promise<Surge[]> {
  const ids = added.map((a) => a.productId);
  if (!ids.length) return [];
  const today = dhakaDayStart(now);
  const inIds = Prisma.sql`i."productId" IN (${Prisma.join(ids)})`;
  const ordered = Prisma.sql`SUM(i.quantity - i."returnedQuantity")`;
  const shopFrom = new Date(today.getTime() - SHOP.days * DAY);
  const allFrom = new Date(today.getTime() - ALL.days * DAY);
  const dhakaDay = Prisma.sql`to_char(o."orderDate" + interval '6 hours', 'YYYY-MM-DD')`;

  const [todayRows, shopRows, dayRows, [open], products] = await Promise.all([
    // Later invoices are left out: two orders at the same moment each see only what came before them
    prisma.$queryRaw<{ productId: string; total: number; mine: number; shops: number }[]>`
      SELECT i."productId" AS "productId", ${ordered}::int AS total,
             COALESCE(SUM(i.quantity - i."returnedQuantity") FILTER (WHERE o."userId" = ${userId}), 0)::int AS mine,
             COUNT(DISTINCT o."userId")::int AS shops
      FROM "OrderItem" i JOIN "Order" o ON o.id = i."orderId"
      WHERE ${inIds} AND o."orderDate" >= ${today} AND o.status::text <> 'CANCELLED'
        AND (o."invoiceNo" !~ '^[0-9]+$' OR LPAD(o."invoiceNo", 30, '0') <= LPAD(${invoiceNo}, 30, '0'))
      GROUP BY 1`,
    prisma.$queryRaw<{ productId: string; samples: number; usual: number; ownDays: number; own: number | null }[]>`
      SELECT "productId", COUNT(*)::int AS samples,
             (percentile_disc(0.9) WITHIN GROUP (ORDER BY units))::int AS usual,
             (COUNT(*) FILTER (WHERE "userId" = ${userId}))::int AS "ownDays",
             (percentile_disc(0.5) WITHIN GROUP (ORDER BY units) FILTER (WHERE "userId" = ${userId}))::int AS own
      FROM (
        SELECT i."productId", o."userId", ${dhakaDay} AS day, ${ordered} AS units
        FROM "OrderItem" i JOIN "Order" o ON o.id = i."orderId"
        WHERE ${inIds} AND o."orderDate" >= ${shopFrom} AND o."orderDate" < ${today} AND o.status::text <> 'CANCELLED'
        GROUP BY 1, 2, 3
      ) d WHERE units > 0 GROUP BY 1`,
    prisma.$queryRaw<{ productId: string; units: number }[]>`
      SELECT i."productId" AS "productId", ${ordered}::int AS units
      FROM "OrderItem" i JOIN "Order" o ON o.id = i."orderId"
      WHERE ${inIds} AND o."orderDate" >= ${allFrom} AND o."orderDate" < ${today} AND o.status::text <> 'CANCELLED'
      GROUP BY i."productId", ${dhakaDay}`,
    prisma.$queryRaw<{ days: number }[]>`
      SELECT COUNT(DISTINCT ${dhakaDay})::int AS days FROM "Order" o
      WHERE o."orderDate" >= ${allFrom} AND o."orderDate" < ${today} AND o.status::text <> 'CANCELLED'`,
    prisma.product.findMany({ where: { id: { in: ids } }, select: { id: true, name: true } }),
  ]);

  const names = new Map(products.map((p) => [p.id, p.name]));
  const out: Surge[] = [];
  for (const { productId, quantity } of added) {
    const t = todayRows.find((r) => r.productId === productId);
    if (!t) continue; // cancelled in the meantime
    const product = names.get(productId) ?? "?";

    const h = shopRows.find((r) => r.productId === productId);
    const known = !!h && h.samples >= SHOP.needSamples;
    const shopLimit = Math.max(
      known ? Math.max(SHOP.min, SHOP.times * h.usual) : SHOP.noHistory,
      h && h.ownDays >= SHOP.ownNeedDays ? SHOP.ownTimes * (h.own ?? 0) : 0,
    );
    const mineBefore = t.mine - quantity;
    if (level(t.mine, shopLimit) > level(mineBefore, shopLimit))
      out.push({ kind: "SHOP", product, today: t.mine, shops: 1, usual: known ? h.usual : null });

    // days without this product count as 0
    const perDay = dayRows.filter((r) => r.productId === productId).map((r) => r.units);
    while (perDay.length < open.days) perDay.push(0);
    perDay.sort((a, b) => a - b);
    const enough = open.days >= ALL.needOpenDays;
    const average = enough ? perDay.reduce((a, b) => a + b, 0) / open.days : 0;
    const busy = enough ? perDay[Math.ceil(perDay.length * 0.9) - 1] : 0;
    const allLimit = enough ? Math.max(ALL.min, ALL.times * average, ALL.busyTimes * busy) : ALL.noHistory;
    const allLevel = (total: number, shops: number) => (shops < ALL.shops ? 0 : level(total, allLimit));
    if (allLevel(t.total, t.shops) > allLevel(t.total - quantity, t.shops - (mineBefore <= 0 ? 1 : 0)))
      out.push({ kind: "ALL", product, today: t.total, shops: t.shops, usual: enough ? Math.round(average * 10) / 10 : null });
  }
  return out;
}
