// src/lib/avg-cost.ts — moving average buying cost of each product.
//
// Every time boxes come IN with a price, the product's average buying cost is updated, using the boxes
// physically in the shop before this buy ("on hand"):
//
//     on hand = stock + boxes held by orders not delivered yet (PENDING / PROCESSING / SHIPPED)
//               (stock already goes down when an order is placed, but those boxes are still in the shop
//                until they are delivered, and they cost what we paid for them)
//
//     on hand ≤ 0   →  average = this rate  (nothing left from earlier buys)
//     on hand > 0   →  average = (on hand × old average + boxes × rate) ÷ (on hand + boxes)
//
// Boxes going out (sales, missing, returns to supplier, manual corrections) do not change the average.
// When an order is delivered, a database trigger copies the product's average into each line
// (OrderItem.unitCost) and it never changes after that — so a day's profit stays the same for ever.
// Example: buy 10 × ৳540 → avg 540. A shop orders 15 → stock −5, but 10 boxes are still on hand.
//          buy 5 × ৳541 → on hand 10 → avg (10×540 + 5×541) ÷ 15 = 540.3333.
//          deliver 15 × ৳545 → cost 15 × 540.3333 = ৳8,105, sale ৳8,175 → profit ৳70.
import type { Prisma } from "@prisma/client";

type Tx = Prisma.TransactionClient;

/**
 * Call right after moveStock() for boxes coming in with a price.
 * @param stockAfter the balance moveStock() returned (the stock row stays locked until the transaction ends,
 *                   so two buys of the same product at once are worked out one after the other)
 */
export async function addToAverageCost(tx: Tx, productId: string, boxes: number, rate: number, stockAfter: number | null) {
  if (!(boxes > 0) || !(rate >= 0) || stockAfter === null) return;
  const p = await tx.product.findUnique({ where: { id: productId }, select: { avgCost: true, costPrice: true } });
  if (!p) return;
  const held = await tx.$queryRaw<{ n: bigint }[]>`
    SELECT COALESCE(SUM(i.quantity - i."shortQuantity" - i."missingQuantity" - i."returnedQuantity" - i."faultReturnQuantity"), 0)::bigint AS n
    FROM "OrderItem" i JOIN "Order" o ON o.id = i."orderId"
    WHERE i."productId" = ${productId} AND o.status IN ('PENDING', 'PROCESSING', 'SHIPPED')`;
  const before = stockAfter - boxes + Number(held[0]?.n ?? 0);
  const old = p.avgCost ?? p.costPrice ?? rate;
  const avg = before <= 0 ? rate : (before * old + boxes * rate) / (before + boxes);
  await tx.product.update({ where: { id: productId }, data: { avgCost: avg } });
}
