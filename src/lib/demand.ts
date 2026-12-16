// Product demand: which products shops order, how much, how often, and whether it is growing.
// Counted on orders PLACED in the period (any status except cancelled). Quantities are what the
// shops wanted: ordered − their own returns (boxes we could not send still show real demand).
//
//   units      boxes wanted                       orders   orders that had it
//   shops      different shops                    days     days it was ordered on
//   value      wanted boxes × price paid
//   share      days / open days (days the platform had any order)
//   how often  Daily ≥ 80% of open days · Frequent ≥ 40% · Weekly ≥ one day a week · Occasional
//   trend      units vs the same-length period just before (% change)
import { Prisma } from "@prisma/client";
import { prisma } from "./prisma";
import { dhakaDayKey } from "./dhaka-time";

const DAY = 864e5;
export type Frequency = "DAILY" | "FREQUENT" | "WEEKLY" | "OCCASIONAL";

export function frequencyOf(days: number, openDays: number): Frequency {
  if (openDays <= 0 || days <= 0) return "OCCASIONAL";
  const share = days / openDays;
  if (share >= 0.8) return "DAILY";
  if (share >= 0.4) return "FREQUENT";
  if (days >= Math.max(1, Math.floor(openDays / 7))) return "WEEKLY";
  return "OCCASIONAL";
}

type Agg = { productId: string; units: number; orders: number; shops: number; days: number; value: number };

async function aggregate(from: Date, to: Date, productId?: string) {
  const one = productId ? Prisma.sql`AND i."productId" = ${productId}` : Prisma.empty;
  return prisma.$queryRaw<Agg[]>`
    SELECT i."productId" AS "productId",
           SUM(i.quantity - i."returnedQuantity")::int AS units,
           COUNT(DISTINCT o.id)::int AS orders,
           COUNT(DISTINCT o."userId")::int AS shops,
           COUNT(DISTINCT to_char(o."orderDate" + interval '6 hours', 'YYYY-MM-DD'))::int AS days,
           SUM((i.quantity - i."returnedQuantity") * i.price)::float8 AS value
    FROM "OrderItem" i JOIN "Order" o ON o.id = i."orderId"
    WHERE o."orderDate" >= ${from} AND o."orderDate" < ${to} AND o.status::text <> 'CANCELLED' ${one}
    GROUP BY 1`;
}

async function openDaysIn(from: Date, to: Date) {
  const r = await prisma.$queryRaw<{ day: string }[]>`
    SELECT DISTINCT to_char("orderDate" + interval '6 hours', 'YYYY-MM-DD') AS day
    FROM "Order" WHERE "orderDate" >= ${from} AND "orderDate" < ${to} AND status::text <> 'CANCELLED'
    ORDER BY 1`;
  return r.map((x) => x.day);
}

/** Units per product per day, for the small charts */
async function dailyUnits(from: Date, to: Date, productId?: string) {
  const one = productId ? Prisma.sql`AND i."productId" = ${productId}` : Prisma.empty;
  return prisma.$queryRaw<{ productId: string; day: string; units: number }[]>`
    SELECT i."productId" AS "productId", to_char(o."orderDate" + interval '6 hours', 'YYYY-MM-DD') AS day,
           SUM(i.quantity - i."returnedQuantity")::int AS units
    FROM "OrderItem" i JOIN "Order" o ON o.id = i."orderId"
    WHERE o."orderDate" >= ${from} AND o."orderDate" < ${to} AND o.status::text <> 'CANCELLED' ${one}
    GROUP BY 1, 2`;
}

/** Every calendar day of the period, for the charts (so gaps show as 0) */
function dayKeys(from: Date, to: Date) {
  const out: string[] = [];
  for (let t = from.getTime(); t < to.getTime(); t += DAY) out.push(dhakaDayKey(new Date(t)));
  return [...new Set(out)];
}

export async function productDemand(from: Date, to: Date) {
  const len = to.getTime() - from.getTime();
  const prevFrom = new Date(from.getTime() - len);
  const [now, prev, open, daily] = await Promise.all([aggregate(from, to), aggregate(prevFrom, from), openDaysIn(from, to), dailyUnits(from, to)]);
  const prevBy = new Map(prev.map((p) => [p.productId, p]));
  const ids = [...new Set([...now.map((n) => n.productId), ...prev.map((p) => p.productId)])];
  const products = await prisma.product.findMany({
    where: { id: { in: ids } },
    select: { id: true, name: true, slug: true, image: true, category: true, sellPrice: true, status: true, brand: { select: { name: true } }, generic: { select: { name: true } } },
  });
  const info = new Map(products.map((p) => [p.id, p]));
  const days = dayKeys(from, to);
  const series = new Map<string, Map<string, number>>();
  for (const d of daily) {
    let m = series.get(d.productId);
    if (!m) series.set(d.productId, (m = new Map()));
    m.set(d.day, d.units);
  }

  const rows = now
    .filter((n) => info.has(n.productId))
    .map((n) => {
      const p = info.get(n.productId)!;
      const before = prevBy.get(n.productId);
      const prevUnits = before?.units ?? 0;
      return {
        productId: n.productId,
        name: p.name,
        slug: p.slug,
        image: p.image,
        category: p.category,
        brand: p.brand?.name ?? null,
        generic: p.generic?.name ?? null,
        price: p.sellPrice,
        selling: p.status && p.sellPrice > 0,
        units: n.units,
        orders: n.orders,
        shops: n.shops,
        days: n.days,
        value: Math.round(n.value * 100) / 100,
        frequency: frequencyOf(n.days, open.length),
        prevUnits,
        /** null = new in this period */
        trend: prevUnits > 0 ? Math.round(((n.units - prevUnits) / prevUnits) * 100) : null,
        perDay: days.map((d) => series.get(n.productId)?.get(d) ?? 0),
      };
    });

  // products ordered before but not at all now: demand that stopped
  const stopped = prev
    .filter((p) => !now.some((n) => n.productId === p.productId) && info.has(p.productId))
    .sort((a, b) => b.units - a.units)
    .slice(0, 20)
    .map((p) => ({ productId: p.productId, name: info.get(p.productId)!.name, prevUnits: p.units, prevShops: p.shops }));

  return { openDays: open.length, days, rows, stopped };
}

/** One product: which shops order it, and how much, in the period */
export async function productShops(productId: string, from: Date, to: Date) {
  const [shops, daily, open] = await Promise.all([
    prisma.$queryRaw<{ userId: string; units: number; orders: number; last: Date }[]>`
      SELECT o."userId" AS "userId", SUM(i.quantity - i."returnedQuantity")::int AS units, COUNT(DISTINCT o.id)::int AS orders, MAX(o."orderDate") AS last
      FROM "OrderItem" i JOIN "Order" o ON o.id = i."orderId"
      WHERE i."productId" = ${productId} AND o."orderDate" >= ${from} AND o."orderDate" < ${to} AND o.status::text <> 'CANCELLED'
      GROUP BY 1 ORDER BY 2 DESC LIMIT 100`,
    dailyUnits(from, to, productId),
    openDaysIn(from, to),
  ]);
  const users = await prisma.user.findMany({ where: { id: { in: shops.map((s) => s.userId) } }, select: { id: true, name: true, shopName: true, phone: true } });
  const who = new Map(users.map((u) => [u.id, u]));
  const days = dayKeys(from, to);
  const per = new Map(daily.map((d) => [d.day, d.units]));
  return {
    openDays: open.length,
    perDay: days.map((d) => ({ day: d, units: per.get(d) ?? 0 })),
    shops: shops.map((s) => ({ ...s, shop: who.get(s.userId)?.shopName || who.get(s.userId)?.name || "", phone: who.get(s.userId)?.phone ?? "" })),
  };
}
