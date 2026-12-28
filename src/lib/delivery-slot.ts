// src/lib/delivery-slot.ts — morning / evening deliveries
//   Shop:  picks a day and a slot at checkout (deliveryOptions)
//   Admin: dispatches and buys for one delivery at a time: a day + Morning or Evening (a "run")
// A run holds the orders of that slot up to that day (so a missed order is not forgotten), plus orders
// without a slot (placed before slots existed): those go with whichever run comes first.
import type { DeliverySlot, Prisma } from "@prisma/client";
import { dhakaDayKey, dhakaDayStart } from "./dhaka-time";

const DAY = 24 * 3600 * 1000;
/** how many days ahead a shop can choose, today included */
const DAYS_AHEAD = 7;

/** slot null = both; day null = every order whatever its day */
export type DeliveryRun = { slot: DeliverySlot | null; day: Date | null };
export const EVERY_ORDER: DeliveryRun = { slot: null, day: null };

export const readSlot = (v: unknown): DeliverySlot | null => (v === "MORNING" || v === "EVENING" ? v : null);

/** "2026-12-27" → the last moment of that day in Dhaka (how Order.deliveryDate is saved). null if it is not a day. */
export function readDay(v: unknown): Date | null {
  if (typeof v !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(v)) return null;
  const d = new Date(`${v}T23:59:59.999+06:00`);
  return !Number.isNaN(d.getTime()) && dhakaDayKey(d) === v ? d : null;
}

/** The run in a request body: {slot: "MORNING" | "EVENING" | "ALL", day}. null = not chosen properly. */
export function readRun(b: { slot?: unknown; day?: unknown } | null | undefined): DeliveryRun | null {
  const slot = readSlot(b?.slot);
  const day = readDay(b?.day);
  return day && (slot || b?.slot === "ALL") ? { slot, day } : null;
}

export function runWhere(run: DeliveryRun): Prisma.OrderWhereInput {
  if (!run.slot && !run.day) return {};
  return {
    OR: [
      { deliverySlot: null },
      { ...(run.slot ? { deliverySlot: run.slot } : {}), ...(run.day ? { deliveryDate: { lte: run.day } } : {}) },
    ],
  };
}

/** Until when a shop can order for a day's delivery: minutes after midnight (Dhaka) of that same day. Set by the admin. */
export type SlotCutoffs = Record<DeliverySlot, number>;
export const slotCutoffs = (s: { morningCutoffMinutes: number; eveningCutoffMinutes: number } | null): SlotCutoffs => ({
  MORNING: s?.morningCutoffMinutes ?? 6 * 60,
  EVENING: s?.eveningCutoffMinutes ?? 12 * 60,
});

/** Days and slots a shop can choose now. Today keeps the slots whose cutoff has not come yet; a day with none is left out. */
export function deliveryOptions(now: Date, cutoffs: SlotCutoffs): { day: string; slots: DeliverySlot[] }[] {
  const start = dhakaDayStart(now).getTime();
  const out: { day: string; slots: DeliverySlot[] }[] = [];
  for (let i = 0; i < DAYS_AHEAD; i++) {
    const day = start + i * DAY;
    const slots = (["MORNING", "EVENING"] as const).filter((slot) => now.getTime() < day + cutoffs[slot] * 60_000);
    if (slots.length) out.push({ day: dhakaDayKey(new Date(day)), slots });
  }
  return out;
}

/** Today's daily cutoff (Dhaka time) and whether it has passed: for the minimum first order, not for the delivery slots */
export function cutoffPassed(now: Date, s: { dailyCutoffHour: number; dailyCutoffMinute: number } | null) {
  const cutoff = new Date(dhakaDayStart(now).getTime() + ((s?.dailyCutoffHour ?? 11) * 60 + (s?.dailyCutoffMinute ?? 0)) * 60_000);
  return { cutoff, passed: now > cutoff };
}

/**
 * Splits one shop's open orders into the groups that become one invoice each: same day and same slot.
 * An order whose day has passed (kept back at dispatch) joins the shop's next delivery of the same slot.
 * Orders without a slot are one group, as before slots existed.
 */
export function splitByDelivery<T extends { deliverySlot: DeliverySlot | null; deliveryDate: Date }>(orders: T[], now = new Date()): T[][] {
  const today = dhakaDayKey(now);
  const groups = new Map<string, T[]>();
  const put = (key: string, o: T) => groups.set(key, [...(groups.get(key) ?? []), o]);
  for (const o of orders) {
    if (!o.deliverySlot) {
      put("none", o);
      continue;
    }
    let day = dhakaDayKey(o.deliveryDate);
    if (day < today)
      day =
        orders
          .filter((x) => x.deliverySlot === o.deliverySlot)
          .map((x) => dhakaDayKey(x.deliveryDate))
          .filter((d) => d >= today)
          .sort()[0] ?? "past";
    put(`${o.deliverySlot}:${day}`, o);
  }
  return [...groups.values()];
}
