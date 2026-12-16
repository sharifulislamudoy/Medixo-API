// src/lib/payments.ts
// Customer money in one rule:
//   due = (amount of every DELIVERED order) − (every payment)
// A payment made for one order (orderId) pays that order first; anything over it, and every payment
// made against the account, clears the oldest delivered orders first. Each order's paymentStatus (PAID / PARTIAL_PAID / DUE)
// is worked out again from that rule after every change, so it can never drift:
// an invoice edited after delivery, a deleted payment, a return… the numbers always agree.
// Money in paisa.
import type { PaymentMethod, PaymentStatus, Prisma } from "@prisma/client";
import { toPaisa, toTaka } from "./invoice";

type Tx = Prisma.TransactionClient;
type Db = Tx | typeof import("./prisma").prisma;

export class PaymentError extends Error {
  status = 400;
}

/** Billed, paid and due of one customer (taka). due < 0 = paid in advance. */
export async function customerAccount(db: Db, userId: string, opts: { excludeOrderId?: string } = {}) {
  const [billed, paid] = await Promise.all([
    db.order.aggregate({
      where: { userId, status: "DELIVERED", ...(opts.excludeOrderId ? { id: { not: opts.excludeOrderId } } : {}) },
      _sum: { totalAmount: true },
    }),
    db.payment.aggregate({ where: { userId }, _sum: { amount: true } }),
  ]);
  const b = toPaisa(billed._sum.totalAmount ?? 0);
  const p = toPaisa(paid._sum.amount ?? 0);
  return { billed: toTaka(b), paid: toTaka(p), due: toTaka(b - p) };
}

/** Due of many customers at once: Map userId → due (taka), only customers with a non-zero balance */
export async function dueByCustomer(db: Db, userIds?: string[]) {
  const where = userIds ? { userId: { in: userIds } } : {};
  const [billed, paid] = await Promise.all([
    db.order.groupBy({ by: ["userId"], where: { ...where, status: "DELIVERED" }, _sum: { totalAmount: true } }),
    db.payment.groupBy({ by: ["userId"], where, _sum: { amount: true } }),
  ]);
  const m = new Map<string, number>();
  for (const r of billed) m.set(r.userId, toPaisa(r._sum.totalAmount ?? 0));
  for (const r of paid) m.set(r.userId, (m.get(r.userId) ?? 0) - toPaisa(r._sum.amount ?? 0));
  const out = new Map<string, number>();
  for (const [k, v] of m) if (v !== 0) out.set(k, toTaka(v));
  return out;
}

const orderSort = [{ orderDate: "asc" as const }, { createdAt: "asc" as const }, { id: "asc" as const }];

/**
 * How much of each delivered order is paid, in paisa.
 *   1. money given for a specific order pays that order (up to its amount)
 *   2. the rest (account payments + anything over) pays the oldest delivered orders first
 * Returns the orders (all, oldest first) and Map orderId → paid paisa (delivered orders only).
 */
async function allocate(db: Db, userId: string) {
  const [orders, groups] = await Promise.all([
    db.order.findMany({ where: { userId }, select: { id: true, status: true, totalAmount: true, paymentStatus: true }, orderBy: orderSort }),
    db.payment.groupBy({ by: ["orderId"], where: { userId }, _sum: { amount: true } }),
  ]);
  const total = new Map<string, number>();
  for (const o of orders) if (o.status === "DELIVERED") total.set(o.id, Math.max(0, toPaisa(o.totalAmount)));
  const paid = new Map<string, number>();
  let pool = 0;
  for (const g of groups) {
    const amount = toPaisa(g._sum.amount ?? 0);
    const t = g.orderId ? total.get(g.orderId) : undefined;
    if (t === undefined) {
      pool += amount;
      continue;
    }
    const take = Math.min(t, amount);
    paid.set(g.orderId!, take);
    pool += amount - take;
  }
  for (const o of orders) {
    const t = total.get(o.id);
    if (t === undefined) continue;
    const have = paid.get(o.id) ?? 0;
    const take = Math.max(0, Math.min(t - have, pool));
    paid.set(o.id, have + take);
    pool -= take;
  }
  return { orders, total, paid };
}

/** Re-works every order's paymentStatus of one customer. Orders that are not delivered are DUE. */
export async function syncPaymentStatus(tx: Tx, userId: string) {
  const { orders, total, paid } = await allocate(tx, userId);
  const changed: Record<PaymentStatus, string[]> = { DUE: [], PARTIAL_PAID: [], PAID: [] };
  for (const o of orders) {
    let next: PaymentStatus = "DUE";
    const t = total.get(o.id);
    if (t !== undefined) {
      const p = paid.get(o.id) ?? 0;
      next = t <= 0 || p >= t ? "PAID" : p > 0 ? "PARTIAL_PAID" : "DUE";
    }
    if (next !== o.paymentStatus) changed[next].push(o.id);
  }
  // Plain SQL on purpose: a paid / due label is not a change to the order, so updatedAt must not move
  // ("delivered today" counts and the delivery app's edit check both read updatedAt).
  for (const [status, ids] of Object.entries(changed))
    if (ids.length) await tx.$executeRaw`UPDATE "Order" SET "paymentStatus" = ${status}::"PaymentStatus" WHERE id = ANY(${ids}::text[])`;
}

/** How much of each delivered order is paid. Map orderId → paid (taka). */
export async function paidPerOrder(db: Db, userId: string) {
  const { paid } = await allocate(db, userId);
  const m = new Map<string, number>();
  for (const [id, p] of paid) m.set(id, toTaka(p));
  return m;
}

/** Labels of every customer worked out again with the current rule (run once at start-up; only changed rows are written) */
export async function resyncAllPaymentStatus(db: typeof import("./prisma").prisma) {
  const users = await db.order.findMany({ where: { status: "DELIVERED" }, distinct: ["userId"], select: { userId: true } });
  for (const { userId } of users) await db.$transaction((tx) => syncPaymentStatus(tx, userId));
  return users.length;
}

export type NewPayment = {
  userId: string;
  amount: number;
  method: PaymentMethod;
  orderId?: string | null;
  collectedById?: string | null;
  /** admin who wrote it down (empty = recorded by the delivery man at the door) */
  recordedById?: string | null;
  note?: string | null;
  createdAt?: Date;
  /** refuse more than the customer owes (delivery men); the admin may take an advance */
  maxDue?: boolean;
};

/** One money change per customer at a time (two collections at once cannot both pass the due check) */
export const lockCustomer = (tx: Tx, userId: string) => tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${"pay:" + userId}))`;

export async function recordPayment(tx: Tx, p: NewPayment) {
  await lockCustomer(tx, p.userId);
  const amount = Number(p.amount);
  if (!Number.isFinite(amount) || amount <= 0) throw new PaymentError("Amount must be above 0.");
  const paisa = toPaisa(amount);
  if (p.maxDue) {
    const { due } = await customerAccount(tx, p.userId);
    if (paisa > toPaisa(due)) throw new PaymentError(`Only ৳${Math.max(0, due).toFixed(2)} is due.`);
  }
  const created = await tx.payment.create({
    data: {
      userId: p.userId,
      amount: toTaka(paisa),
      method: p.method,
      orderId: p.orderId ?? null,
      collectedById: p.collectedById ?? null,
      recordedById: p.recordedById ?? null,
      note: p.note?.trim() ? p.note.trim().slice(0, 300) : null,
      ...(p.createdAt ? { createdAt: p.createdAt } : {}),
    },
  });
  await syncPaymentStatus(tx, p.userId);
  return created;
}
