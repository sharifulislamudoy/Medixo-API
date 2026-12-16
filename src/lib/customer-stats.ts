// src/lib/customer-stats.ts
// Customer activity, all from delivered orders (what the customer really kept and pays for):
//   - points: 1 point for every ৳1000, counted on the running total, so ৳800 + ৳700 = 1 point
//   - month / day totals, rank in the month (leaderboard)
//   - activity status for the admin: new, active, slowing down, inactive (was regular, now quiet)
// Order cancelled or returned → it never counts. An invoice edited after delivery changes the numbers at once.
import type { Prisma } from "@prisma/client";
import { toPaisa, toTaka } from "./invoice";
import { addMonths, daysOfMonth, dhakaDayKey, dhakaMonthKey, dhakaMonthRange } from "./dhaka-time";

type Db = Prisma.TransactionClient | typeof import("./prisma").prisma;

export const TAKA_PER_POINT = 1000;
const DAY = 24 * 3600 * 1000;

/** Points for a running delivered total (taka) */
export const pointsFor = (total: number) => Math.floor(toPaisa(total) / toPaisa(TAKA_PER_POINT));

/** Every shop's delivered total in a month, highest first, with rank (same total = same rank) */
export async function monthRanking(db: Db, monthKey: string) {
  const { start, end } = dhakaMonthRange(monthKey);
  const rows = await db.order.groupBy({
    by: ["userId"],
    where: { status: "DELIVERED", orderDate: { gte: start, lt: end }, user: { role: "SHOP_OWNER" } },
    _sum: { totalAmount: true },
    _count: { _all: true },
  });
  const list = rows
    .map((r) => ({ userId: r.userId, total: toTaka(toPaisa(r._sum.totalAmount ?? 0)), orders: r._count._all }))
    .filter((r) => r.total > 0)
    .sort((a, b) => b.total - a.total);
  let rank = 0;
  let last = -1;
  return list.map((r, i) => {
    if (toPaisa(r.total) !== last) {
      rank = i + 1;
      last = toPaisa(r.total);
    }
    return { ...r, rank };
  });
}

/** "Rahman Pharmacy" → "R***** Pharmacy": other shops on the leaderboard stay private */
const COMMON = new Set(["pharmacy", "pharma", "medical", "medicine", "medicines", "store", "stores", "hall", "drug", "drugs", "house", "center", "centre", "and", "&", "ltd", "shop", "corner"]);
export function maskName(name: string) {
  return name
    .trim()
    .split(/\s+/)
    .map((w) => (COMMON.has(w.toLowerCase()) || w.length <= 1 ? w : w[0] + "*".repeat(Math.min(w.length - 1, 6))))
    .join(" ");
}

/** Monthly and daily totals of one customer + points + rank. For the customer's own screen and the admin. */
export async function customerStats(db: Db, userId: string, opts: { month?: string; months?: number; maskOthers?: boolean } = {}) {
  const monthKey = opts.month ?? dhakaMonthKey(new Date());
  const { start: mStart, end: mEnd } = dhakaMonthRange(monthKey);
  const monthsBack = opts.months ?? 12;
  const firstKey = addMonths(dhakaMonthKey(new Date()), -(monthsBack - 1));
  const { start: histStart } = dhakaMonthRange(firstKey);

  const [delivered, lifetime, inProgress, ranking] = await Promise.all([
    db.order.findMany({
      where: { userId, status: "DELIVERED", orderDate: { gte: histStart } },
      select: { orderDate: true, totalAmount: true },
    }),
    db.order.aggregate({ where: { userId, status: "DELIVERED" }, _sum: { totalAmount: true } }),
    db.order.aggregate({
      where: { userId, status: { in: ["PENDING", "PROCESSING", "SHIPPED"] } },
      _sum: { totalAmount: true },
      _count: { _all: true },
    }),
    monthRanking(db, monthKey),
  ]);

  // months (oldest → newest)
  const months: { month: string; total: number; orders: number }[] = [];
  for (let i = 0; i < monthsBack; i++) months.push({ month: addMonths(firstKey, i), total: 0, orders: 0 });
  const mIndex = new Map(months.map((m, i) => [m.month, i]));
  const monthPaisa = new Map<string, number>();
  for (const o of delivered) {
    const k = dhakaMonthKey(o.orderDate);
    const i = mIndex.get(k);
    if (i === undefined) continue;
    months[i].orders++;
    monthPaisa.set(k, (monthPaisa.get(k) ?? 0) + toPaisa(o.totalAmount));
  }
  for (const m of months) m.total = toTaka(monthPaisa.get(m.month) ?? 0);

  // days of the chosen month (the chosen month may be older than the 12 months above)
  const dayOrders =
    mStart >= histStart
      ? delivered.filter((o) => o.orderDate >= mStart && o.orderDate < mEnd)
      : await db.order.findMany({ where: { userId, status: "DELIVERED", orderDate: { gte: mStart, lt: mEnd } }, select: { orderDate: true, totalAmount: true } });
  const dayMap = new Map(daysOfMonth(monthKey).map((d) => [d, { date: d, total: 0, orders: 0 }]));
  const dayPaisa = new Map<string, number>();
  for (const o of dayOrders) {
    const d = dayMap.get(dhakaDayKey(o.orderDate));
    if (!d) continue;
    d.orders++;
    dayPaisa.set(d.date, (dayPaisa.get(d.date) ?? 0) + toPaisa(o.totalAmount));
  }
  const today = dhakaDayKey(new Date());
  const days = [...dayMap.values()].filter((d) => d.date <= today).map((d) => ({ ...d, total: toTaka(dayPaisa.get(d.date) ?? 0) }));

  // points on the running total
  const life = lifetime._sum.totalAmount ?? 0;
  const beforeMonth = await db.order.aggregate({ where: { userId, status: "DELIVERED", orderDate: { lt: dhakaMonthRange(dhakaMonthKey(new Date())).start } }, _sum: { totalAmount: true } });
  const points = pointsFor(life);
  const pointsThisMonth = points - pointsFor(beforeMonth._sum.totalAmount ?? 0);
  const toNextPoint = toTaka(toPaisa(TAKA_PER_POINT) - (toPaisa(life) % toPaisa(TAKA_PER_POINT)));

  // leaderboard of the chosen month
  const mine = ranking.find((r) => r.userId === userId) ?? null;
  const top = ranking.slice(0, 10);
  const users = await db.user.findMany({ where: { id: { in: top.map((r) => r.userId) } }, select: { id: true, name: true, shopName: true } });
  const nameOf = new Map(users.map((u) => [u.id, u.shopName || u.name]));
  const leaderboard = top.map((r) => ({
    rank: r.rank,
    name: r.userId === userId || !opts.maskOthers ? nameOf.get(r.userId) ?? "" : maskName(nameOf.get(r.userId) ?? "Shop"),
    total: r.total,
    me: r.userId === userId,
  }));

  const month = months.find((m) => m.month === monthKey) ?? { month: monthKey, total: toTaka(dayOrders.reduce((s, o) => s + toPaisa(o.totalAmount), 0)), orders: dayOrders.length };
  return {
    month: { ...month, rank: mine?.rank ?? null, shops: ranking.length },
    months,
    days,
    points,
    pointsThisMonth,
    toNextPoint,
    lifetime: toTaka(toPaisa(life)),
    inProgress: { orders: inProgress._count._all, total: toTaka(toPaisa(inProgress._sum.totalAmount ?? 0)) },
    leaderboard,
  };
}

export type ActivityStatus = "NEW" | "ACTIVE" | "SLOWING" | "INACTIVE" | "OCCASIONAL" | "NEVER";

/**
 * Activity of every shop, for the admin.
 *   INACTIVE   was regular (3+ orders in the 90 days before the last one) and has not ordered for `inactiveAfterDays`
 *   SLOWING    last 30 days under half of its usual month (average of the 90 days before), usual month ≥ ৳1000
 *   NEW        first order in the last 30 days
 *   OCCASIONAL orders, but not regularly
 *   NEVER      never ordered
 * "Ordered" = any order that was not cancelled; amounts = delivered orders.
 */
export function activityOf(
  c: { firstOrderAt: Date | null; lastOrderAt: Date | null; ordersBeforeLast90: number; last30: number; prev90: number },
  inactiveAfterDays: number,
  now = new Date(),
): ActivityStatus {
  if (!c.lastOrderAt || !c.firstOrderAt) return "NEVER";
  const since = (now.getTime() - c.lastOrderAt.getTime()) / DAY;
  const regular = c.ordersBeforeLast90 >= 3;
  if (regular && since >= inactiveAfterDays) return "INACTIVE";
  if ((now.getTime() - c.firstOrderAt.getTime()) / DAY < 30) return "NEW";
  const usual = c.prev90 / 3;
  if (regular && usual >= 1000 && c.last30 < usual / 2) return "SLOWING";
  return regular ? "ACTIVE" : "OCCASIONAL";
}
