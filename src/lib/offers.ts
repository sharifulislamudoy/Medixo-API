// src/lib/offers.ts
// Offer settings (Admin > Settings) and the offer decision when an order is processed.
//   - Order offer: offer % when (ordered − customer returns) is above the minimum amount
//   - Monthly offer: a customer whose delivered orders last month reached the monthly minimum
//     gets the monthly % on the FIRST order processed this month (once per month)
// The terms are copied onto the order, so changing a setting later never changes an old invoice.
import type { Prisma } from "@prisma/client";
import { calcInvoicePaisa, NO_OFFER, recalcOrder, toPaisa } from "./invoice";
import { dhakaMonthRange } from "./dhaka-time";
import { PHONE_ERROR, normalizeBdPhone } from "./phone";

type Db = Prisma.TransactionClient | typeof import("./prisma").prisma;

export type AppSettingsValue = {
  orderOfferMin: number;
  minDeliveryAmount: number;
  orderOfferPercent: number;
  monthlyOfferEnabled: boolean;
  monthlyOfferMin: number;
  monthlyOfferPercent: number;
  inactiveAfterDays: number;
  reorderReminders: boolean;
  tierTarget: number;
  tierDailyMin: number;
  tierGoldNearPercent: number;
  tierSilverMinDays: number;
  invoiceCompany: string;
  invoiceAddress: string;
  invoicePhone: string;
  invoiceEmail: string;
  invoiceWebsite: string;
  customerSiteUrl: string;
};

export const DEFAULT_SETTINGS: AppSettingsValue = {
  orderOfferMin: 4000,
  minDeliveryAmount: 500,
  orderOfferPercent: 1,
  monthlyOfferEnabled: false,
  monthlyOfferMin: 100000,
  monthlyOfferPercent: 1,
  inactiveAfterDays: 14,
  reorderReminders: true,
  tierTarget: 100000,
  tierDailyMin: 500,
  tierGoldNearPercent: 80,
  tierSilverMinDays: 4,
  invoiceCompany: "Medixo",
  invoiceAddress: "747, East Jurain, Dhaka 1204",
  invoicePhone: "+8801995322033",
  invoiceEmail: "office.medixo@gmail.com",
  invoiceWebsite: "https://medixo.vercel.app",
  customerSiteUrl: "http://localhost:3000",
};

export async function getAppSettings(db: Db): Promise<AppSettingsValue> {
  const s = await db.appSettings.findUnique({ where: { id: "default" } });
  if (!s) return DEFAULT_SETTINGS;
  const { id: _id, updatedAt: _u, ...v } = s;
  return v;
}

export class SettingsError extends Error {}

/** Checks and cleans settings sent by the admin. `savedPhone`: the invoice phone now in the database. */
export function readSettings(b: Record<string, unknown>, savedPhone?: string): AppSettingsValue {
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
    // (older screens do not send it: keep 500)
    minDeliveryAmount: b?.minDeliveryAmount === undefined ? DEFAULT_SETTINGS.minDeliveryAmount : money("minDeliveryAmount", 1_000_000),
    orderOfferPercent: pct("orderOfferPercent"),
    monthlyOfferEnabled: b?.monthlyOfferEnabled === true,
    monthlyOfferMin: money("monthlyOfferMin", 100_000_000),
    monthlyOfferPercent: pct("monthlyOfferPercent"),
    inactiveAfterDays: days,
    // on unless the admin turned it off
    reorderReminders: b?.reorderReminders !== false,
    ...tierRules(b),
    ...invoiceSettings(b, savedPhone),
  };
}

/** Printed invoice header and the customer site address (for the barcode link) */
function invoiceSettings(b: Record<string, unknown>, savedPhone?: string) {
  const text = (k: keyof AppSettingsValue, max: number) => {
    const v = b?.[k];
    if (v === undefined || v === null) return String(DEFAULT_SETTINGS[k]);
    if (typeof v !== "string") throw new SettingsError("Invoice details must be text.");
    const t = v.trim();
    if (t.length > max) throw new SettingsError(`Invoice details: at most ${max} letters.`);
    return t;
  };
  const company = text("invoiceCompany", 80);
  if (!company) throw new SettingsError("Invoice: enter the company name.");
  const site = text("customerSiteUrl", 200).replace(/\/+$/, "");
  let ok = false;
  try {
    ok = ["http:", "https:"].includes(new URL(site).protocol);
  } catch {}
  if (!ok) throw new SettingsError("Customer website must start with http:// or https:// (e.g. https://medixo.com.bd).");
  const email = text("invoiceEmail", 100);
  if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new SettingsError("Invoice email looks wrong (e.g. office.medixo@gmail.com).");
  // an old number that does not fit may stay while other settings are saved; a new one must be right
  const typedPhone = text("invoicePhone", 60);
  const phone = normalizeBdPhone(typedPhone) ?? typedPhone;
  if (phone && phone !== savedPhone && !normalizeBdPhone(phone)) throw new SettingsError(`Invoice phone: ${PHONE_ERROR}`);
  return {
    invoiceCompany: company,
    invoiceAddress: text("invoiceAddress", 200),
    invoicePhone: phone,
    invoiceEmail: email,
    invoiceWebsite: text("invoiceWebsite", 120).replace(/\/+$/, ""),
    customerSiteUrl: site,
  };
}

/** Tier rules; a value not sent keeps the default (older admin screens do not send them) */
function tierRules(b: Record<string, unknown>) {
  const num = (k: string, def: number) => (b?.[k] === undefined || b?.[k] === null || b?.[k] === "" ? def : Number(b[k]));
  const target = num("tierTarget", DEFAULT_SETTINGS.tierTarget);
  const dailyMin = num("tierDailyMin", DEFAULT_SETTINGS.tierDailyMin);
  const near = num("tierGoldNearPercent", DEFAULT_SETTINGS.tierGoldNearPercent);
  const days = num("tierSilverMinDays", DEFAULT_SETTINGS.tierSilverMinDays);
  if (!Number.isFinite(target) || target < 1 || target > 100_000_000) throw new SettingsError("Tier target: enter an amount from 1 to 10,00,00,000.");
  if (!Number.isFinite(dailyMin) || dailyMin < 0 || dailyMin > target) throw new SettingsError("Daily minimum: 0 up to the target.");
  if (!Number.isFinite(near) || near < 1 || near > 100) throw new SettingsError("Gold: enter 1 to 100 % of the target.");
  if (!Number.isInteger(days) || days < 1 || days > 31) throw new SettingsError("Silver: enter 1 to 31 days.");
  return { tierTarget: Math.round(target * 100) / 100, tierDailyMin: Math.round(dailyMin * 100) / 100, tierGoldNearPercent: near, tierSilverMinDays: days };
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

/** Which offers an order gets (order offer, monthly offer, personal offers). Reads only, writes nothing:
 *  used when an order is processed AND for the checkout preview, so both always agree. */
export async function decideOffers(
  db: Db,
  order: {
    id?: string;
    userId: string;
    orderDate: Date;
    personalOfferIds?: string[] | null;
    placedAt?: Date[];
    items: (Parameters<typeof calcInvoicePaisa>[0][number] & { productId: string })[];
  },
  settings: AppSettingsValue,
) {
  const gross = calcInvoicePaisa(order.items, NO_OFFER).gross;
  const offerPercent = settings.orderOfferPercent > 0 && gross > toPaisa(settings.orderOfferMin) ? settings.orderOfferPercent : 0;
  const offerMinAmount: number = settings.orderOfferMin;

  let bonusPercent = 0;
  if (settings.monthlyOfferEnabled && settings.monthlyOfferPercent > 0) {
    const { prevKey, start, end } = dhakaMonthRange(order.orderDate);
    // once a month: another (not cancelled) order of this month already has it → not this one
    const taken = await db.order.count({
      where: {
        userId: order.userId,
        ...(order.id ? { id: { not: order.id } } : {}),
        bonusPercent: { gt: 0 },
        status: { not: "CANCELLED" },
        orderDate: { gte: start, lt: end },
      },
    });
    if (!taken) {
      const last = await deliveredInMonth(db, order.userId, prevKey);
      if (toPaisa(last) >= toPaisa(settings.monthlyOfferMin)) bonusPercent = settings.monthlyOfferPercent;
    }
  }

  // ---- personal offers
  const had = order.personalOfferIds ?? [];
  const placed = order.placedAt?.length ? order.placedAt : [order.orderDate];
  const first = new Date(Math.min(...placed.map((d) => d.getTime())));
  const last = new Date(Math.max(...placed.map((d) => d.getTime())));
  const candidates = (
    await db.customerOffer.findMany({
      // an offer this order already had stays, even if it was cancelled or ended later (the shop was promised it)
      where: {
        userId: order.userId,
        OR: [{ id: { in: had } }, { cancelledAt: null, startsAt: { lte: last }, endsAt: { gt: first } }],
      },
      orderBy: { createdAt: "asc" },
    })
  )
    // placed inside the window (for a merged order: any of its parts), or already promised to this order
    .filter((o) => had.includes(o.id) || placed.some((d) => o.startsAt <= d && d < o.endsAt))
    // a one-time offer used by ANOTHER order is gone
    .filter((o) => !o.oneTime || !o.usedAt || had.includes(o.id));
  const used: string[] = [];

  // personal order offer: the highest one whose minimum this order passes. It is taken AFTER the
  // order offer (both apply): billed − order offer − personal % of what is left → rounding → net.
  const orderOffer = candidates
    .filter((o) => o.kind === "ORDER" && gross > toPaisa(o.minAmount ?? 0))
    .sort((a, b) => b.percent - a.percent)[0];
  let personalPercent = 0;
  let personalMinAmount: number | null = null;
  if (orderOffer) {
    personalPercent = orderOffer.percent;
    personalMinAmount = orderOffer.minAmount ?? null;
    used.push(orderOffer.id);
  }

  // product offers: highest extra % per product
  const extraFor = new Map<string, { percent: number; id: string }>();
  for (const o of candidates.filter((c) => c.kind === "PRODUCT"))
    for (const pid of o.productIds) if ((extraFor.get(pid)?.percent ?? 0) < o.percent) extraFor.set(pid, { percent: o.percent, id: o.id });
  for (const line of order.items) {
    const e = extraFor.get(line.productId);
    if (e && !used.includes(e.id)) used.push(e.id);
  }
  return {
    offerPercent, offerMinAmount, bonusPercent, personalPercent, personalMinAmount,
    extraFor, used, orderOffer: orderOffer && used.includes(orderOffer.id) ? orderOffer : null,
  };
}

/**
 * Decides an order's offer when it is processed (and again if processing runs again before delivery).
 *   order offer    settings (e.g. above ৳4000 → 1%)
 *   personal order personal ORDER offer of this shop, taken after the order offer on what is left
 *   monthly offer  settings (once a month)
 *   product offers personal PRODUCT offers → extra % on those lines
 * Personal offers count when the order was PLACED inside the offer's window.
 * Returns the terms written on the order.
 */
export async function applyProcessingOffer(
  tx: Prisma.TransactionClient,
  order: {
    id: string;
    userId: string;
    orderDate: Date;
    personalOfferIds?: string[] | null;
    /** merged orders: when each part was placed (default: orderDate) */
    placedAt?: Date[];
    items: (Parameters<typeof calcInvoicePaisa>[0][number] & { id: string; productId: string })[];
  },
  settings: AppSettingsValue,
) {
  const d = await decideOffers(tx, order, settings);
  const { offerPercent, offerMinAmount, bonusPercent, personalPercent, personalMinAmount, used } = d;
  for (const line of order.items) {
    const next = d.extraFor.get(line.productId)?.percent ?? 0;
    if (line.extraDiscountPercent !== next) await tx.orderItem.update({ where: { id: line.id }, data: { extraDiscountPercent: next } });
  }
  const had = order.personalOfferIds ?? [];

  // one-time offers: mark used; free the ones this order no longer uses
  const now = new Date();
  const freed = had.filter((id) => !used.includes(id));
  if (freed.length) await tx.customerOffer.updateMany({ where: { id: { in: freed }, oneTime: true }, data: { usedAt: null } });
  if (used.length) await tx.customerOffer.updateMany({ where: { id: { in: used }, oneTime: true, usedAt: null }, data: { usedAt: now } });

  const terms = { offerPercent, offerMinAmount, bonusPercent, personalPercent, personalMinAmount };
  await tx.order.update({ where: { id: order.id }, data: { ...terms, personalOfferIds: used } });
  return terms;
}

/** A cancelled order gives its one-time personal offers back */
export async function releasePersonalOffers(tx: Prisma.TransactionClient, order: { id: string; personalOfferIds?: string[] | null }) {
  const ids = order.personalOfferIds ?? [];
  if (!ids.length) return;
  await tx.customerOffer.updateMany({ where: { id: { in: ids }, oneTime: true }, data: { usedAt: null } });
  await tx.order.update({ where: { id: order.id }, data: { personalOfferIds: [] } });
}

/**
 * Decides the offers of an order again from its current lines and saves the total.
 * Used when an order is placed and whenever its lines change while it is PENDING, so the customer,
 * the admin, the invoice and every report show the same payable amount from the first moment.
 */
export async function refreshOffers(tx: Prisma.TransactionClient, orderId: string, settings?: AppSettingsValue) {
  const order = await tx.order.findUniqueOrThrow({ where: { id: orderId }, include: { items: true } });
  await applyProcessingOffer(tx, order, settings ?? (await getAppSettings(tx)));
  return recalcOrder(tx, orderId);
}
