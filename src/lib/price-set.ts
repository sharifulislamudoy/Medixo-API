// src/lib/price-set.ts
// The one place where a single product's MRP / cost / sell price is saved by hand
// (product edit form, create form, Pricing). Bulk rules use src/lib/bulk-price.ts.
import type { Prisma } from "@prisma/client";
import { cleanMoney, toPaisa } from "./invoice";

type Tx = Prisma.TransactionClient;

export class PriceInputError extends Error {}

export type PriceInput = { mrp?: unknown; costPrice?: unknown; sellPrice?: unknown };

/** Reads the three optional price fields. Empty string / undefined = "not sent". */
export function readPriceInput(b: PriceInput) {
  const num = (v: unknown, name: string) => {
    if (v === undefined || v === null || v === "") return undefined;
    const n = Number(v);
    if (!Number.isFinite(n) || n < 0) throw new PriceInputError(`${name} must be 0 or more.`);
    return cleanMoney(n);
  };
  return { mrp: num(b?.mrp, "MRP"), costPrice: num(b?.costPrice, "Cost"), sellPrice: num(b?.sellPrice, "Sell price") };
}

export const hasPriceInput = (p: ReturnType<typeof readPriceInput>) =>
  p.mrp !== undefined || p.costPrice !== undefined || p.sellPrice !== undefined;

/** Purchase discount on MRP, % (shown in purchase screens) */
export const purchaseDiscount = (mrp: number, cost: number) =>
  mrp > 0 && cost > 0 ? Math.round(((mrp - cost) / mrp) * 10000) / 100 : null;

/** Margin on cost, % */
export const marginOnCost = (sell: number, cost: number) => (cost > 0 ? Math.round(((sell - cost) / cost) * 10000) / 100 : 0);

/**
 * Saves MRP / cost / sell price of one product. Fields left undefined keep their value.
 * Sell price may not go above MRP. A sell price change is written to price history.
 */
export async function setProductPrices(tx: Tx, productId: string, input: ReturnType<typeof readPriceInput>, actorId?: string | null) {
  const p = await tx.product.findUnique({ where: { id: productId }, select: { mrp: true, costPrice: true, sellPrice: true } });
  if (!p) throw new PriceInputError("Product not found.");
  const next = {
    mrp: input.mrp ?? p.mrp,
    costPrice: input.costPrice ?? p.costPrice,
    sellPrice: input.sellPrice ?? p.sellPrice,
  };
  if (next.mrp > 0 && toPaisa(next.sellPrice) > toPaisa(next.mrp))
    throw new PriceInputError(`Sell price cannot be above MRP ৳${next.mrp.toFixed(2)}.`);
  const changed =
    toPaisa(next.mrp) !== toPaisa(p.mrp) || toPaisa(next.costPrice) !== toPaisa(p.costPrice) || toPaisa(next.sellPrice) !== toPaisa(p.sellPrice);
  if (!changed) return next;
  await tx.product.update({
    where: { id: productId },
    data: {
      ...next,
      costMargin: purchaseDiscount(next.mrp, next.costPrice),
      profitMargin: marginOnCost(next.sellPrice, next.costPrice),
      // a hand-set price is a fresh decision: alerts are judged again
      priceKeptAtCost: null,
    },
  });
  if (toPaisa(next.sellPrice) !== toPaisa(p.sellPrice))
    await tx.priceChange.create({
      data: {
        productId,
        oldPrice: cleanMoney(p.sellPrice),
        newPrice: next.sellPrice,
        cost: cleanMoney(next.costPrice),
        reason: "MANUAL",
        actorId: actorId ?? null,
      },
    });
  return next;
}
