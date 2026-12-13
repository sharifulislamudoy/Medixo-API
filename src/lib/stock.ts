// src/lib/stock.ts
// The only place stock should change: updates Stock.quantity and writes a StockMovement row
// (type, change, balance after the change, reference, customer/supplier) in the same transaction.
import type { Prisma, StockMovementType } from "@prisma/client";

type Tx = Prisma.TransactionClient;

export type StockMove = {
  productId: string;
  change: number; // + adds to stock, - removes from stock
  type: StockMovementType;
  reference?: string | null; // invoice no, purchase no, PR number...
  party?: string | null; // customer or supplier
  note?: string | null;
};

export async function moveStock(tx: Tx, move: StockMove) {
  const change = Math.trunc(move.change);
  if (!change) return null;
  const stock = await tx.stock.upsert({
    where: { productId: move.productId },
    update: { quantity: { increment: change } },
    create: { productId: move.productId, quantity: change },
    select: { quantity: true },
  });
  await tx.stockMovement.create({
    data: {
      productId: move.productId,
      type: move.type,
      change,
      balance: stock.quantity,
      reference: move.reference ?? null,
      party: move.party ?? null,
      note: move.note ?? null,
    },
  });
  return stock.quantity;
}

/** Sets stock to an exact number (manual edit) and records the difference as an adjustment. */
export async function setStock(tx: Tx, productId: string, quantity: number, note = "Manual stock edit") {
  const current = await tx.stock.findUnique({ where: { productId }, select: { quantity: true } });
  return moveStock(tx, { productId, change: quantity - (current?.quantity ?? 0), type: "ADJUSTMENT", note });
}

export function customerLabel(order: { customerName: string; customerShopName?: string | null }) {
  return order.customerShopName ? `${order.customerName} - ${order.customerShopName}` : order.customerName;
}
