// src/lib/pricing.ts
// Simple pricing. Two settings only (Admin > Pricing):
//   1. Minimum profit on cost, % (e.g. 1.5): the lowest price is cost + 1.5%
//   2. New products: MRP minus X% (optional): a new product gets its price by itself
//
// Rules everywhere:
//   - a price is never above MRP
//   - when the cost goes up and the price falls under the minimum profit, the price is RAISED
//     to the minimum automatically (never lowered automatically)
//   - products the rules cannot fix (no price, cost too close to MRP) are listed under "Needs attention"
// All money is worked in paisa.
import type { Prisma } from "@prisma/client";
import { cleanMoney, toPaisa, toTaka } from "./invoice";

type Tx = Prisma.TransactionClient;
type Db = Tx | typeof import("./prisma").prisma;

export type PricingSettings = { minMargin: number; newProductDiscount: number | null };

export const DEFAULT_MIN_MARGIN = 1.5;

export async function getSettings(db: Db): Promise<PricingSettings> {
  const r = await db.pricingRule.findUnique({ where: { id: "default" }, select: { minMargin: true, newProductDiscount: true } });
  return { minMargin: r?.minMargin ?? DEFAULT_MIN_MARGIN, newProductDiscount: r?.newProductDiscount ?? null };
}

export type PriceStatus =
  /** no sell price: customers cannot see or order it */
  | "NO_PRICE"
  /** no cost yet: profit unknown (it gets one at the first purchase) */
  | "NO_COST"
  /** price is under cost + minimum profit: one click (or the next cost update) fixes it */
  | "BELOW_MIN"
  /** cost + minimum profit is above MRP: no allowed price makes the minimum profit */
  | "COST_TOO_HIGH"
  | "OK";

export type PriceAnalysis = {
  status: PriceStatus;
  cost: number;
  price: number;
  mrp: number;
  /** current profit on cost, % (null without cost or price) */
  margin: number | null;
  minMargin: number;
  /** lowest allowed price = cost + minimum profit, rounded UP to the paisa (null without cost) */
  floor: number | null;
  /** the price the "Fix" button sets (null = nothing to set automatically) */
  fixPrice: number | null;
};

/** cost + min%, in paisa, rounded up so the profit is never under the minimum */
export const floorPaisa = (costP: number, minMargin: number) => Math.ceil((costP * (100 + minMargin)) / 100 - 1e-9);

/** Price for a new product: MRP − discount, but not under the minimum profit. null = cannot price it. */
export function autoPrice(mrp: number, cost: number, s: PricingSettings): number | null {
  const m = toPaisa(mrp);
  if (m <= 0 || s.newProductDiscount == null) return null;
  let p = Math.round((m * (100 - s.newProductDiscount)) / 100);
  const c = toPaisa(cost);
  if (c > 0) {
    const f = floorPaisa(c, s.minMargin);
    if (f > m) return null;
    if (p < f) p = f;
  }
  return p > 0 ? toTaka(p) : null;
}

export function analyse(p: { cost: number; price: number; mrp: number }, s: PricingSettings): PriceAnalysis {
  const cost = toPaisa(p.cost);
  const price = toPaisa(p.price);
  const mrp = toPaisa(p.mrp);
  const floor = cost > 0 ? floorPaisa(cost, s.minMargin) : null;
  const margin = cost > 0 && price > 0 ? Math.round(((price - cost) / cost) * 10000) / 100 : null;
  let status: PriceStatus = "OK";
  let fix: number | null = null;
  if (price <= 0) {
    status = "NO_PRICE";
    const a = autoPrice(p.mrp, p.cost, s);
    fix = a == null ? null : toPaisa(a);
  } else if (cost <= 0) status = "NO_COST";
  else if (floor! > price) {
    if (mrp > 0 && floor! > mrp) status = "COST_TOO_HIGH";
    else {
      status = "BELOW_MIN";
      fix = floor;
    }
  }
  return {
    status,
    cost: p.cost,
    price: p.price,
    mrp: p.mrp,
    margin,
    minMargin: s.minMargin,
    floor: floor == null ? null : toTaka(floor),
    fixPrice: fix == null ? null : toTaka(fix),
  };
}

const marginOf = (price: number, cost: number) => (cost > 0 ? Math.round(((price - cost) / cost) * 10000) / 100 : 0);

/**
 * After a cost change: if the price is now under the minimum profit, raise it to the minimum
 * (never above MRP). Logged in price history as AUTO. Returns the new price, or null if unchanged.
 */
export async function protectPrice(tx: Tx, productId: string, s?: PricingSettings) {
  const settings = s ?? (await getSettings(tx));
  const p = await tx.product.findUnique({ where: { id: productId }, select: { mrp: true, costPrice: true, sellPrice: true } });
  if (!p) return null;
  const a = analyse({ cost: p.costPrice, price: p.sellPrice, mrp: p.mrp }, settings);
  if (a.status !== "BELOW_MIN" || a.fixPrice == null) return null;
  await tx.product.update({ where: { id: productId }, data: { sellPrice: a.fixPrice, profitMargin: marginOf(a.fixPrice, p.costPrice) } });
  await tx.priceChange.create({
    data: { productId, oldPrice: cleanMoney(p.sellPrice), newPrice: a.fixPrice, cost: cleanMoney(p.costPrice), reason: "AUTO" },
  });
  return a.fixPrice;
}

/**
 * New buying rate for a product. The reference cost moves 30% of the way to the new rate,
 * so one expensive (or cheap) buy does not swing prices; a lasting change still comes through.
 * Then the price is protected (raised to the minimum profit if needed).
 */
export async function updateReferenceCost(tx: Tx, productId: string, rate: number) {
  const p = await tx.product.findUniqueOrThrow({ where: { id: productId }, select: { costPrice: true, mrp: true } });
  const old = toPaisa(p.costPrice);
  const next = old > 0 ? Math.round(old * 0.7 + toPaisa(rate) * 0.3) : toPaisa(rate);
  const costPrice = toTaka(next);
  await tx.product.update({
    where: { id: productId },
    data: {
      costPrice,
      // keeps the "Purchase Discount (%)" column in step with the cost
      costMargin: p.mrp > 0 ? Math.round(((p.mrp - costPrice) / p.mrp) * 10000) / 100 : undefined,
    },
  });
  await protectPrice(tx, productId);
  return costPrice;
}
