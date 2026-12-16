// Customer tiers, worked out per calendar month (Dhaka time). Rules are set by the admin (Settings):
//
//   DIAMOND   ordered on EVERY delivery day (at least ৳dailyMin that day) AND reached the target
//   PLATINUM  reached the target, but missed some delivery days
//   GOLD      close to the target (≥ goldNearPercent of it), OR ordered every delivery day without the target
//   SILVER    ordered on at least silverMinDays days (about once a week or more)
//   BRONZE    ordered, but less often than that (e.g. once in 15 days)
//   NONE      no order that month
//
// "Delivery day" = a day the platform was open, seen from the orders themselves: a day on which any
// shop placed an order. Holidays and closed days then never count against anybody.
// Amount = the shop's orders placed that month that are not cancelled or returned (after delivery:
// what it kept, after offers).
// The tier a shop HAS is the tier of the last finished month; this month is shown as "so far".
import { Prisma } from "@prisma/client";
import { prisma } from "./prisma";
import { getAppSettings, type AppSettingsValue } from "./offers";
import { addMonths, dhakaDayKey, dhakaMonthKey, dhakaMonthRange } from "./dhaka-time";
import { toPaisa, toTaka } from "./invoice";

export const TIERS = ["DIAMOND", "PLATINUM", "GOLD", "SILVER", "BRONZE", "NONE"] as const;
export type Tier = (typeof TIERS)[number];
export const tierRank = (t: Tier) => TIERS.length - 1 - TIERS.indexOf(t); // DIAMOND 5 … NONE 0

export type TierRules = { target: number; dailyMin: number; goldNearPercent: number; silverMinDays: number };
export const rulesOf = (s: AppSettingsValue): TierRules => ({
  target: s.tierTarget,
  dailyMin: s.tierDailyMin,
  goldNearPercent: s.tierGoldNearPercent,
  silverMinDays: s.tierSilverMinDays,
});

export type MonthActivity = {
  total: number;
  /** days with any order */
  orderDays: number;
  /** delivery days with at least ৳dailyMin ordered */
  fullDays: number;
  /** delivery days that counted (finished days of the month; today only if the shop already ordered today) */
  requiredDays: number;
  /** delivery days without an order of ৳dailyMin */
  missedDays: number;
  /** every delivery day covered */
  daily: boolean;
  hitTarget: boolean;
};

const OPEN_STATUSES = ["PENDING", "PROCESSING", "SHIPPED", "DELIVERED"];

/** Per shop, one month: total and order days. userIds = null → every shop. */
export async function monthActivity(monthKey: string, rules: TierRules, userIds: string[] | null = null, now = new Date()) {
  const { start, end } = dhakaMonthRange(monthKey);
  const until = end < now ? end : now;
  const today = dhakaDayKey(now);
  const finished = end <= now;

  const [rows, open] = await Promise.all([
    prisma.$queryRaw<{ userId: string; day: string; amount: number }[]>`
      SELECT "userId", to_char("orderDate" + interval '6 hours', 'YYYY-MM-DD') AS day, SUM("totalAmount")::float8 AS amount
      FROM "Order"
      WHERE "orderDate" >= ${start} AND "orderDate" < ${until}
        AND status::text = ANY(${OPEN_STATUSES}::text[])
        ${userIds ? prismaIn(userIds) : emptySql}
      GROUP BY 1, 2`,
    prisma.$queryRaw<{ day: string }[]>`
      SELECT DISTINCT to_char("orderDate" + interval '6 hours', 'YYYY-MM-DD') AS day
      FROM "Order"
      WHERE "orderDate" >= ${start} AND "orderDate" < ${until} AND status::text <> 'CANCELLED'`,
  ]);
  const openDays = new Set(open.map((o) => o.day));

  const byUser = new Map<string, Map<string, number>>();
  for (const r of rows) {
    let m = byUser.get(r.userId);
    if (!m) byUser.set(r.userId, (m = new Map()));
    m.set(r.day, (m.get(r.day) ?? 0) + toPaisa(r.amount));
  }

  const out = new Map<string, MonthActivity>();
  const ids = userIds ?? [...byUser.keys()];
  for (const id of ids) {
    const days = byUser.get(id) ?? new Map<string, number>();
    const total = [...days.values()].reduce((a, b) => a + b, 0);
    let required = 0;
    let full = 0;
    for (const d of openDays) {
      const amount = days.get(d) ?? 0;
      // today is not over: it only counts if the shop has already ordered enough today
      if (!finished && d === today && amount < toPaisa(rules.dailyMin)) continue;
      required++;
      if (amount >= toPaisa(rules.dailyMin)) full++;
    }
    out.set(id, {
      total: toTaka(total),
      orderDays: days.size,
      fullDays: full,
      requiredDays: required,
      missedDays: required - full,
      daily: required > 0 && full === required,
      hitTarget: total >= toPaisa(rules.target),
    });
  }
  return out;
}

// tiny helpers so the optional filter stays a parameterised query
const emptySql = Prisma.empty;
const prismaIn = (ids: string[]) => Prisma.sql`AND "userId" = ANY(${ids}::text[])`;

export function tierOf(a: MonthActivity | undefined, rules: TierRules): Tier {
  if (!a || a.orderDays === 0) return "NONE";
  if (a.daily && a.hitTarget) return "DIAMOND";
  if (a.hitTarget) return "PLATINUM";
  if (a.daily || toPaisa(a.total) >= toPaisa((rules.target * rules.goldNearPercent) / 100)) return "GOLD";
  if (a.orderDays >= rules.silverMinDays) return "SILVER";
  return "BRONZE";
}

/** What this month still needs for the next tier up (plain sentences for the customer) */
export function nextStep(a: MonthActivity, rules: TierRules, current: Tier): { tier: Tier; needs: string[] } | null {
  const taka = (n: number) => "৳" + Math.ceil(n).toLocaleString("en-IN");
  const left = Math.max(0, rules.target - a.total);
  const near = Math.max(0, (rules.target * rules.goldNearPercent) / 100 - a.total);
  switch (current) {
    case "DIAMOND":
      return null;
    case "PLATINUM":
      return { tier: "DIAMOND", needs: [`Order at least ${taka(rules.dailyMin)} on every delivery day (missed ${a.missedDays} so far)`] };
    case "GOLD":
      return a.daily
        ? { tier: "DIAMOND", needs: [`${taka(left)} more this month`, "Keep ordering every delivery day"] }
        : { tier: "PLATINUM", needs: [`${taka(left)} more this month`] };
    case "SILVER":
      return { tier: "GOLD", needs: [`${taka(near)} more this month, or order every delivery day`] };
    case "BRONZE":
    case "NONE":
      return {
        tier: "SILVER",
        needs: [`Order on ${Math.max(1, rules.silverMinDays - a.orderDays)} more day(s) this month`],
      };
  }
}

/** Tiers of many shops: last month (the tier they have), the month before (to see drops), and this month so far */
export async function tiersFor(userIds: string[] | null, now = new Date()) {
  const settings = await getAppSettings(prisma);
  const rules = rulesOf(settings);
  const thisKey = dhakaMonthKey(now);
  const lastKey = addMonths(thisKey, -1);
  const beforeKey = addMonths(thisKey, -2);
  const [cur, last, before] = await Promise.all([
    monthActivity(thisKey, rules, userIds, now),
    monthActivity(lastKey, rules, userIds, now),
    monthActivity(beforeKey, rules, userIds, now),
  ]);
  const ids = userIds ?? [...new Set([...cur.keys(), ...last.keys(), ...before.keys()])];
  const out = new Map<
    string,
    { tier: Tier; lastMonth: Tier; monthBefore: Tier; soFar: Tier; change: "UP" | "DOWN" | "SAME"; activity: MonthActivity | null }
  >();
  for (const id of ids) {
    const lastMonth = tierOf(last.get(id), rules);
    const monthBefore = tierOf(before.get(id), rules);
    const soFar = tierOf(cur.get(id), rules);
    // a shop new this month has no finished month yet: it shows this month's tier
    const tier = lastMonth === "NONE" && monthBefore === "NONE" ? soFar : lastMonth;
    const change = tierRank(lastMonth) > tierRank(monthBefore) ? "UP" : tierRank(lastMonth) < tierRank(monthBefore) ? "DOWN" : "SAME";
    out.set(id, { tier, lastMonth, monthBefore, soFar, change, activity: cur.get(id) ?? null });
  }
  return { rules, months: { thisKey, lastKey, beforeKey }, tiers: out };
}

/** One shop, for its own screen */
export async function myTier(userId: string, now = new Date()) {
  const { rules, months, tiers } = await tiersFor([userId], now);
  const t = tiers.get(userId)!;
  const a = t.activity ?? { total: 0, orderDays: 0, fullDays: 0, requiredDays: 0, missedDays: 0, daily: false, hitTarget: false };
  return {
    tier: t.tier,
    lastMonth: { month: months.lastKey, tier: t.lastMonth },
    thisMonth: { month: months.thisKey, tier: t.soFar, ...a, target: rules.target },
    next: nextStep(a, rules, t.soFar),
    rules,
  };
}
