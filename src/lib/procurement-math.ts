// src/lib/procurement-math.ts
// What the selected orders need from the market, and the most we can pay without losing money.
import { calcInvoicePaisa, keptQty, termsOf, toPaisa } from "./invoice";

type Line = {
  productId: string;
  quantity: number;
  price: number;
  costPrice: number | null;
  shortQuantity: number;
  missingQuantity: number;
  returnedQuantity: number;
  faultReturnQuantity: number;
  extraDiscountPercent: number;
};
type Order = { offerPercent: number; offerMinAmount?: number | null; bonusPercent?: number; personalPercent: number; personalMinAmount: number | null; status: string; items: Line[] };

export type ProductNeed = {
  /** boxes the customers still need (ordered - not found - missing - returned) */
  orderQuantity: number;
  /** what customers pay for them, after the order offer, in paisa */
  revenuePaisa: number;
  /** average customer price per box after the offer: buying above this loses money */
  breakEvenPrice: number | null;
  /** average expected cost saved on the order lines (null if none saved) */
  expectedCost: number | null;
};

/**
 * Per product, over the given orders. Each line's money is reduced by its order's offer,
 * using the same invoice calculation as everywhere else, so the break-even is exact.
 */
export function needsByProduct(orders: Order[], fallbackCost: (productId: string) => number | null) {
  const acc = new Map<string, { qty: number; revenue: number; cost: number; costQty: number }>();
  for (const order of orders) {
    if (order.status === "CANCELLED") continue;
    const inv = calcInvoicePaisa(order.items, termsOf(order));
    for (const l of order.items) {
      const kept = keptQty(l);
      if (kept <= 0) continue;
      const lineBilled = toPaisa(l.price) * kept;
      // Share of the order offer that falls on this line (exact fraction, rounded at the end)
      const lineNet = inv.billed > 0 ? (lineBilled * inv.total) / inv.billed : lineBilled;
      const a = acc.get(l.productId) ?? { qty: 0, revenue: 0, cost: 0, costQty: 0 };
      a.qty += kept;
      a.revenue += lineNet;
      const cost = l.costPrice ?? fallbackCost(l.productId);
      if (cost != null) {
        a.cost += toPaisa(cost) * kept;
        a.costQty += kept;
      }
      acc.set(l.productId, a);
    }
  }
  const out = new Map<string, ProductNeed>();
  for (const [productId, a] of acc)
    out.set(productId, {
      orderQuantity: a.qty,
      revenuePaisa: Math.round(a.revenue),
      // Rounded DOWN to the paisa: never shows a break-even that is a fraction too high
      breakEvenPrice: a.qty ? Math.floor(a.revenue / a.qty) / 100 : null,
      expectedCost: a.costQty ? Math.round(a.cost / a.costQty) / 100 : null,
    });
  return out;
}

/** Default quantity to buy: what the orders need, minus boxes already in stock. */
export function defaultRequired(orderQuantity: number, stock: number) {
  // Orders already took their boxes out of stock, so a negative stock is exactly what is missing.
  return Math.min(orderQuantity, Math.max(0, -stock));
}

export type RateWarning = { productId: string; name: string; rate: number; problem: string };

/** Checks an opening (ceiling) rate before suppliers see it. */
export function checkRate(
  p: { productId: string; name: string; rate: number; mrp: number; breakEvenPrice: number | null },
): RateWarning[] {
  const w: RateWarning[] = [];
  if (p.breakEvenPrice != null && toPaisa(p.rate) > toPaisa(p.breakEvenPrice))
    w.push({ ...p, problem: `above break-even ৳${p.breakEvenPrice.toFixed(2)}: every box loses money` });
  if (p.mrp > 0 && toPaisa(p.rate) > toPaisa(p.mrp))
    w.push({ ...p, problem: `above MRP ৳${p.mrp.toFixed(2)}` });
  if (p.mrp > 0 && toPaisa(p.rate) * 2 < toPaisa(p.mrp))
    w.push({ ...p, problem: `less than half of MRP ৳${p.mrp.toFixed(2)} (typing mistake or wrong box size?)` });
  return w;
}
