// src/lib/order-limit.ts — how many boxes of a product one shop can order
//   Product.orderLimit (5 unless the admin changes it) counts per shop over all its orders that are not delivered yet,
//   whatever their day and slot. So a shop cannot stock up at the old price with many orders or orders for later days.
// Only what a shop orders itself is limited. An admin can still enter or edit a bigger order for a shop.
import type { Prisma } from "@prisma/client";

const NOT_DELIVERED = ["PENDING", "PROCESSING", "SHIPPED"] as const;
export const MAX_ORDER_LIMIT = 9999;

export class OrderLimitInputError extends Error {}

/** An order limit typed by the admin; undefined = not sent */
export function readOrderLimit(v: unknown): number | undefined {
  if (v === undefined) return undefined;
  const n = typeof v === "string" && v.trim() ? Number(v) : v;
  if (typeof n !== "number" || !Number.isInteger(n) || n < 1 || n > MAX_ORDER_LIMIT)
    throw new OrderLimitInputError(`Order limit must be a whole number from 1 to ${MAX_ORDER_LIMIT}.`);
  return n;
}

export type LimitRow = {
  productId: string;
  name: string;
  /** most boxes at a time */
  limit: number;
  /** boxes in the shop's other orders that are not delivered yet */
  already: number;
  /** what this order can still have */
  allowed: number;
};

/** The limit of each product for this shop, with what it already has on order */
export async function orderLimits(
  tx: Prisma.TransactionClient,
  q: { userId: string; productIds: string[]; exceptOrderId?: string },
): Promise<Map<string, LimitRow>> {
  const products = await tx.product.findMany({ where: { id: { in: q.productIds } }, select: { id: true, name: true, orderLimit: true } });
  const rows = await tx.orderItem.groupBy({
    by: ["productId"],
    where: {
      productId: { in: q.productIds },
      order: { userId: q.userId, status: { in: [...NOT_DELIVERED] }, ...(q.exceptOrderId ? { id: { not: q.exceptOrderId } } : {}) },
    },
    _sum: { quantity: true, shortQuantity: true },
  });
  // boxes we could not buy are not coming, so they do not count
  const already = new Map(rows.map((r) => [r.productId, (r._sum.quantity ?? 0) - (r._sum.shortQuantity ?? 0)]));
  return new Map(
    products.map((p) => {
      const had = already.get(p.id) ?? 0;
      return [p.id, { productId: p.id, name: p.name, limit: p.orderLimit, already: had, allowed: Math.max(0, p.orderLimit - had) }];
    }),
  );
}

export function limitText(r: LimitRow) {
  if (!r.already) return `${r.name}: you can order at most ${r.limit} at a time.`;
  const rest = r.allowed ? `you can add ${r.allowed} more` : "you can order more after that is delivered";
  return `${r.name}: at most ${r.limit} at a time. You already have ${r.already} on order, so ${rest}.`;
}

/** Thrown inside the order transaction, so nothing is saved */
export class OrderLimitError extends Error {
  constructor(readonly rows: LimitRow[]) {
    super(limitText(rows[0]) + (rows.length > 1 ? ` (${rows.length - 1} more product(s) are over their limit.)` : ""));
  }
}

/** The answer for a page whose order is over a limit */
export const limitResponse = (e: OrderLimitError) => Response.json({ error: e.message, code: "ORDER_LIMIT", limits: e.rows }, { status: 400 });
