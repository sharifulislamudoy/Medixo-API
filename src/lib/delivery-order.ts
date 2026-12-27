// src/lib/delivery-order.ts
// Shared by the delivery man's missing / return / full-return / deliver actions.
// Every action: check the order is his and SHIPPED, apply the line changes, move stock, recalculate.
import { notifyOrderDelivered } from "./notifications";
import type { OrderStatus } from "@prisma/client";
import { getServerSession } from "./context";
import { prisma } from "./prisma";
import { InvoiceError, assertLine, calcInvoice, recalcOrder, syncOrderStock, termsOf, toPaisa } from "./invoice";
import { mineWhere } from "./rider-orders";
import { PaymentError, lockCustomer, recordPayment, syncPaymentStatus } from "./payments";

export type LineChange = {
  productId: string;
  missingQuantity?: number; // left out in packing (our mistake)
  returnedQuantity?: number; // customer returned by choice
  faultReturnQuantity?: number; // returned because of our mistake
};

export class HttpError extends Error {
  constructor(public status: number, message: string) {
    super(message);
  }
}

export function respond(error: unknown, fallback: string) {
  if (error instanceof HttpError) return Response.json({ error: error.message }, { status: error.status });
  if (error instanceof InvoiceError) return Response.json({ error: error.message }, { status: 400 });
  if (error instanceof PaymentError) return Response.json({ error: error.message }, { status: 400 });
  if ((error as { code?: string }).code === "P2025")
    return Response.json({ error: "Order changed. Refresh to continue." }, { status: 409 });
  console.error(fallback, error);
  return Response.json({ error: fallback }, { status: 500 });
}

/** Loads a SHIPPED order that belongs to the signed-in delivery man. */
export async function loadDeliveryOrder(id: string) {
  const session = await getServerSession();
  if (!session?.user || session.user.role !== "DELIVERY_BOY") throw new HttpError(401, "Unauthorized");
  const me = await prisma.user.findUnique({ where: { id: session.user.id }, select: { id: true, deliveryCodeId: true } });
  if (!me) throw new HttpError(401, "Unauthorized");
  const order = await prisma.order.findUnique({
    where: { id },
    include: { items: { include: { product: { select: { name: true } } } } },
  });
  if (!order) throw new HttpError(404, "Order not found");
  // his own route, less what the admin gave to someone else, plus what was given to him
  if (!(await prisma.order.count({ where: { id, AND: [mineWhere(me)] } }))) throw new HttpError(403, "This order is not assigned to you");
  if (order.status !== "SHIPPED") throw new HttpError(400, "Only SHIPPED orders can be changed");
  return { order, me };
}

type Loaded = Awaited<ReturnType<typeof loadDeliveryOrder>>;

/** Adds the requested counts to the lines (they are added to what is already recorded). */
export function applyChanges(order: Loaded["order"], changes: LineChange[]) {
  if (!Array.isArray(changes) || changes.some((c) => !c || typeof c.productId !== "string"))
    throw new HttpError(400, "Invalid items data");
  if (new Set(changes.map((c) => c.productId)).size !== changes.length)
    throw new HttpError(400, "Each product must appear once");
  const byProduct = new Map(changes.map((c) => [c.productId, c]));
  for (const c of changes)
    if (!order.items.some((l) => l.productId === c.productId))
      throw new HttpError(400, `Product ${c.productId} is not part of this order`);
  return order.items.map((l) => {
    const c = byProduct.get(l.productId);
    if (!c) return l;
    const add = (n: unknown) => {
      const v = n === undefined ? 0 : Number(n);
      if (!Number.isSafeInteger(v) || v < 0) throw new HttpError(400, `Invalid quantity for ${l.product.name}`);
      return v;
    };
    const next = {
      ...l,
      missingQuantity: l.missingQuantity + add(c.missingQuantity),
      returnedQuantity: l.returnedQuantity + add(c.returnedQuantity),
      faultReturnQuantity: l.faultReturnQuantity + add(c.faultReturnQuantity),
    };
    assertLine(next, l.product.name);
    return next;
  });
}

/**
 * Saves the new lines (+ status), moves stock for the difference, recalculates the invoice and
 * records the cash collected (if any). paymentStatus is never set by hand: it follows the payments.
 * collect: taka taken from the customer now ("ORDER_TOTAL" = exactly this order's new total).
 */
export async function saveDeliveryChange(
  loaded: Loaded,
  afterLines: Loaded["order"]["items"],
  next: { status?: OrderStatus; collect?: number | "ORDER_TOTAL"; paymentNote?: string },
  note: string,
) {
  const { order, me } = loaded;
  const riderId = me.id;
  const invoice = await prisma.$transaction(async (tx) => {
    // Claim this version: a double tap or a parallel admin edit gets 409 instead of counting twice
    await tx.order.update({
      where: { id: order.id, status: "SHIPPED", updatedAt: order.updatedAt },
      data: {
        status: next.status,
        ...(next.status === "DELIVERED" ? { deliveredAt: new Date() } : next.status ? { deliveredAt: null } : {}),
        updatedAt: new Date(Math.max(Date.now(), order.updatedAt.getTime() + 1)),
      },
    });
    // The row is locked now: make sure the admin did not give this delivery to someone else meanwhile
    if (!(await tx.order.count({ where: { id: order.id, AND: [mineWhere(me)] } })))
      throw new HttpError(403, "This order is not assigned to you");
    // finished: it stays his in earnings and history, whoever has the code later
    if (next.status)
      await tx.orderRider.upsert({ where: { orderId: order.id }, update: { riderId }, create: { orderId: order.id, riderId } });
    for (const l of afterLines) {
      const old = order.items.find((o) => o.id === l.id)!;
      if (
        old.missingQuantity !== l.missingQuantity ||
        old.returnedQuantity !== l.returnedQuantity ||
        old.faultReturnQuantity !== l.faultReturnQuantity
      )
        await tx.orderItem.update({
          where: { id: l.id },
          data: {
            missingQuantity: l.missingQuantity,
            returnedQuantity: l.returnedQuantity,
            faultReturnQuantity: l.faultReturnQuantity,
          },
        });
    }
    await syncOrderStock(
      tx,
      order,
      { status: order.status, lines: order.items },
      { status: next.status ?? order.status, lines: afterLines },
      note,
    );
    const invoice = await recalcOrder(tx, order.id);
    await lockCustomer(tx, order.userId);
    const collect = next.collect === "ORDER_TOTAL" ? invoice.total : Number(next.collect ?? 0);
    if (!Number.isFinite(collect) || collect < 0) throw new HttpError(400, "Collected amount must be 0 or more");
    // At the door the delivery man may also take the shop's old due. recordPayment (maxDue) refuses more than
    // the shop owes in all; the money pays this order first, then the oldest due.
    if (toPaisa(collect) > 0)
      await recordPayment(tx, {
        userId: order.userId,
        amount: collect,
        method: "CASH",
        orderId: order.id,
        collectedById: riderId,
        note: next.paymentNote ?? "Collected at delivery",
        maxDue: true,
      });
    else await syncPaymentStatus(tx, order.userId);
    return invoice;
  });
  if (next.status === "DELIVERED") await notifyOrderDelivered(order.id);
  return invoice;
}

/** Old app versions send paymentStatus PAID / DUE: PAID = this order's full amount collected */
export const collectFromStatus = (paymentStatus: unknown) => (paymentStatus === "PAID" ? ("ORDER_TOTAL" as const) : 0);

export const preview = (order: Loaded["order"], afterLines: Loaded["order"]["items"]) =>
  Response.json({
    before: calcInvoice(order.items, termsOf(order)),
    invoice: calcInvoice(afterLines, termsOf(order)),
  });

/** Turns the delivery app's { productId, returnedQuantity, reason } into the two return counters. */
export function returnChanges(items: unknown): LineChange[] {
  if (!Array.isArray(items)) throw new HttpError(400, "Invalid items data");
  return items.map((i: any) => {
    if (!i || typeof i.productId !== "string") throw new HttpError(400, "Invalid items data");
    const reason = i.reason ?? "CUSTOMER";
    if (reason !== "CUSTOMER" && reason !== "OUR_FAULT") throw new HttpError(400, "Invalid return reason");
    return reason === "OUR_FAULT"
      ? { productId: i.productId, faultReturnQuantity: i.returnedQuantity }
      : { productId: i.productId, returnedQuantity: i.returnedQuantity };
  });
}
