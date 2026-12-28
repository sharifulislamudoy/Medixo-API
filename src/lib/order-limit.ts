// src/lib/order-limit.ts — how many boxes of a product one shop can order
//   Product.orderLimit (5 unless the admin changes it) counts per shop and per delivery: the same day and the same
//   Morning / Evening. All of the shop's orders for that delivery are added together, so splitting an order does not help.
// Only what a shop orders itself is limited. An admin can still enter or edit a bigger order for a shop.
import type { DeliverySlot, Prisma } from "@prisma/client";
import { dhakaDayStart } from "./dhaka-time";

const DAY = 24 * 3600 * 1000;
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

export type Delivery = { deliveryDate: Date; deliverySlot: DeliverySlot | null };
export type LimitRow = {
  productId: string;
  name: string;
  /** most boxes for one delivery */
  limit: number;
  /** boxes in the shop's other orders for the same delivery */
  already: number;
  /** what this order can still have */
  allowed: number;
};

/**
 * The limit of each product for this shop and delivery. delivery null = not chosen yet: other orders are not counted.
 * An order without a slot (a page opened before slots existed) counts for both slots of its day.
 */
export async function orderLimits(
  tx: Prisma.TransactionClient,
  q: { userId: string; productIds: string[]; delivery: Delivery | null; exceptOrderId?: string },
): Promise<Map<string, LimitRow>> {
  const products = await tx.product.findMany({ where: { id: { in: q.productIds } }, select: { id: true, name: true, orderLimit: true } });
  const already = new Map<string, number>();
  if (q.delivery) {
    const from = dhakaDayStart(q.delivery.deliveryDate);
    const rows = await tx.orderItem.groupBy({
      by: ["productId"],
      where: {
        productId: { in: q.productIds },
        order: {
          userId: q.userId,
          status: { not: "CANCELLED" },
          deliveryDate: { gte: from, lt: new Date(from.getTime() + DAY) },
          ...(q.delivery.deliverySlot ? { OR: [{ deliverySlot: q.delivery.deliverySlot }, { deliverySlot: null }] } : {}),
          ...(q.exceptOrderId ? { id: { not: q.exceptOrderId } } : {}),
        },
      },
      _sum: { quantity: true },
    });
    for (const r of rows) already.set(r.productId, r._sum.quantity ?? 0);
  }
  return new Map(
    products.map((p) => {
      const had = already.get(p.id) ?? 0;
      return [p.id, { productId: p.id, name: p.name, limit: p.orderLimit, already: had, allowed: Math.max(0, p.orderLimit - had) }];
    }),
  );
}

export function limitText(r: LimitRow) {
  if (!r.already) return `${r.name}: you can order at most ${r.limit} for one delivery.`;
  const rest = r.allowed ? `you can add ${r.allowed} more` : "you cannot add more";
  return `${r.name}: at most ${r.limit} for one delivery. You already ordered ${r.already}, so ${rest}.`;
}

/** Thrown inside the order transaction, so nothing is saved */
export class OrderLimitError extends Error {
  constructor(readonly rows: LimitRow[]) {
    super(limitText(rows[0]) + (rows.length > 1 ? ` (${rows.length - 1} more product(s) are over their limit.)` : ""));
  }
}

/** The answer for a page whose order is over a limit */
export const limitResponse = (e: OrderLimitError) => Response.json({ error: e.message, code: "ORDER_LIMIT", limits: e.rows }, { status: 400 });
