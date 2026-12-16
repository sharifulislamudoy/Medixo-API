// src/lib/offers.ts
// Offer settings (Admin > Settings) and the offer decision when an order is processed.
//   - Order offer: offer % when (ordered − customer returns) is above the minimum amount
//   - Monthly offer: a customer whose delivered orders last month reached the monthly minimum
//     gets the monthly % on the FIRST order processed this month (once per month)
// The terms are copied onto the order, so changing a setting later never changes an old invoice.
import type { Prisma } from "@prisma/client";
import { calcInvoicePaisa, NO_OFFER, toPaisa } from "./invoice";
import { dhakaMonthRange } from "./dhaka-time";

type Db = Prisma.TransactionClient | typeof import("./prisma").prisma;

export type AppSettingsValue = {
  orderOfferMin: number;
  orderOfferPercent: number;
  monthlyOfferEnabled: boolean;
  monthlyOfferMin: number;
  monthlyOfferPercent: number;
  inactiveAfterDays: number;
};

export const DEFAULT_SETTINGS: AppSettingsValue = {
  orderOfferMin: 4000,
  orderOfferPercent: 1,
  monthlyOfferEnabled: false,
  monthlyOfferMin: 100000,
  monthlyOfferPercent: 1,
  inactiveAfterDays: 14,
};

export async function getAppSettings(db: Db): Promise<AppSettingsValue> {
  const s = await db.appSettings.findUnique({ where: { id: "default" } });
  if (!s) return DEFAULT_SETTINGS;
  const { id: _id, updatedAt: _u, ...v } = s;
  return v;
}

export class SettingsError extends Error {}

/** Checks and cleans settings sent by the admin */
export function readSettings(b: Record<string, unknown>): AppSettingsValue {
  const money = (k: string, max: number) => {
    const v = Number(b?.[k]);
    if (!Number.isFinite(v) || v < 0 || v > max) throw new SettingsError(`${k}: enter an amount from 0 to ${max}.`);
    return Math.round(v * 100) / 100;
  };
  const pct = (k: string) => {
    const v = Number(b?.[k]);
    if (!Number.isFinite(v) || v < 0 || v > 50) throw new SettingsError(`${k}: enter a percentage from 0 to 50.`);
    return Math.round(v * 100) / 100;
  };
  const days = Number(b?.inactiveAfterDays);
  if (!Number.isInteger(days) || days < 3 || days > 365) throw new SettingsError("Inactive after: enter 3 to 365 days.");
  return {
    orderOfferMin: money("orderOfferMin", 10_000_000),
    orderOfferPercent: pct("orderOfferPercent"),
    monthlyOfferEnabled: b?.monthlyOfferEnabled === true,
    monthlyOfferMin: money("monthlyOfferMin", 100_000_000),
    monthlyOfferPercent: pct("monthlyOfferPercent"),
    inactiveAfterDays: days,
  };
}

/** Customer's delivered amount in a Dhaka calendar month (what the monthly offer and points count) */
export async function deliveredInMonth(db: Db, userId: string, monthKey: string) {
  const { start, end } = dhakaMonthRange(monthKey);
  const r = await db.order.aggregate({
    where: { userId, status: "DELIVERED", orderDate: { gte: start, lt: end } },
    _sum: { totalAmount: true },
  });
  return r._sum.totalAmount ?? 0;
}

/**
 * Decides an order's offer when it is processed (and again if processing runs again before delivery).
 * Returns the terms written on the order.
 */
export async function applyProcessingOffer(
  tx: Prisma.TransactionClient,
  order: { id: string; userId: string; orderDate: Date; items: Parameters<typeof calcInvoicePaisa>[0] },
  settings: AppSettingsValue,
) {
  const gross = calcInvoicePaisa(order.items, NO_OFFER).gross;
  const offerPercent = settings.orderOfferPercent > 0 && gross > toPaisa(settings.orderOfferMin) ? settings.orderOfferPercent : 0;

  let bonusPercent = 0;
  if (settings.monthlyOfferEnabled && settings.monthlyOfferPercent > 0) {
    const { prevKey, start, end } = dhakaMonthRange(order.orderDate);
    // once a month: another (not cancelled) order of this month already has it → not this one
    const taken = await tx.order.count({
      where: {
        userId: order.userId,
        id: { not: order.id },
        bonusPercent: { gt: 0 },
        status: { not: "CANCELLED" },
        orderDate: { gte: start, lt: end },
      },
    });
    if (!taken) {
      const last = await deliveredInMonth(tx, order.userId, prevKey);
      if (toPaisa(last) >= toPaisa(settings.monthlyOfferMin)) bonusPercent = settings.monthlyOfferPercent;
    }
  }
  const terms = { offerPercent, offerMinAmount: settings.orderOfferMin, bonusPercent };
  await tx.order.update({ where: { id: order.id }, data: terms });
  return terms;
}
