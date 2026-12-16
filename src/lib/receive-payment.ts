// Money the office receives for a shop's due (the admin writes it down).
//   BANK              bank / mobile banking
//   CASH              cash at the office
//   CASH + viaRiderId cash the shop gave a delivery man, who brought it to the office
// "Full" = exactly what is due now (of one order, or of the whole shop), worked out inside the same
// transaction, so a click can never take a paisa too much or too little.
import { BadRequestException, NotFoundException } from "@nestjs/common";
import { prisma } from "./prisma";
import { toPaisa, toTaka } from "./invoice";
import { PaymentError, customerAccount, lockCustomer, paidPerOrder, recordPayment } from "./payments";

export type ReceiveBody = {
  amount?: number;
  full?: boolean;
  method?: string;
  viaRiderId?: string | null;
  orderId?: string | null;
  note?: string | null;
  /** "2026-12-15": the day the money came (default now) */
  date?: string | null;
  /** refuse more than is due (no advance) */
  noAdvance?: boolean;
};

const OFFSET = 6 * 3600 * 1000;
const DAY = 24 * 3600 * 1000;

function paidOn(key: string) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(key)) throw new BadRequestException("Dates must look like 2026-12-01.");
  const [y, m, d] = key.split("-").map(Number);
  const at = new Date(Date.UTC(y, m - 1, d) - OFFSET + 12 * 3600 * 1000); // midday of that day
  if (at.getTime() > Date.now() + DAY) throw new BadRequestException("Date cannot be in the future.");
  return at;
}

export async function receivePayment(adminId: string, userId: string, b: ReceiveBody) {
  if (b?.method !== "BANK" && b?.method !== "CASH") throw new BadRequestException("Choose bank or cash.");
  const u = await prisma.user.findUnique({ where: { id: userId }, select: { role: true } });
  if (!u || u.role !== "SHOP_OWNER") throw new NotFoundException("Customer not found.");

  let collectedById = adminId;
  let riderName: string | null = null;
  if (b.viaRiderId) {
    if (b.method !== "CASH") throw new BadRequestException("Money through a delivery man is cash.");
    const r = await prisma.user.findUnique({ where: { id: b.viaRiderId }, select: { role: true, name: true } });
    if (!r || r.role !== "DELIVERY_BOY") throw new BadRequestException("Delivery man not found.");
    collectedById = b.viaRiderId;
    riderName = r.name;
  }
  if (b.orderId) {
    const o = await prisma.order.findUnique({ where: { id: b.orderId }, select: { userId: true, status: true } });
    if (!o || o.userId !== userId) throw new BadRequestException("That order is not this shop's.");
    if (o.status !== "DELIVERED") throw new BadRequestException("Only a delivered order can be paid.");
  }
  const createdAt = b.date ? paidOn(b.date) : undefined;

  try {
    return await prisma.$transaction(async (tx) => {
      await lockCustomer(tx, userId);
      const account = await customerAccount(tx, userId);
      const shopDue = Math.max(0, toPaisa(account.due));
      let limit = shopDue;
      if (b.orderId) {
        const paid = await paidPerOrder(tx, userId);
        const o = await tx.order.findUniqueOrThrow({ where: { id: b.orderId }, select: { totalAmount: true } });
        limit = Math.max(0, toPaisa(o.totalAmount) - toPaisa(paid.get(b.orderId) ?? 0));
      }
      const amount = b.full ? toTaka(limit) : Number(b.amount);
      if (b.full && limit <= 0) throw new PaymentError(b.orderId ? "This order is already paid." : "Nothing is due.");
      if (!Number.isFinite(amount) || amount <= 0) throw new PaymentError("Amount must be above 0.");
      if (b.noAdvance && toPaisa(amount) > limit)
        throw new PaymentError(`Only ৳${toTaka(limit).toFixed(2)} is due${b.orderId ? " on this order" : ""}.`);
      const noteParts = [riderName ? `Brought by ${riderName}` : null, b.note?.trim() || null].filter(Boolean);
      const p = await recordPayment(tx, {
        userId,
        amount,
        method: b.method as "BANK" | "CASH",
        orderId: b.orderId ?? null,
        collectedById,
        recordedById: adminId,
        note: noteParts.length ? noteParts.join(" · ") : null,
        createdAt,
      });
      return { payment: p, account: await customerAccount(tx, userId) };
    });
  } catch (e) {
    if (e instanceof PaymentError) throw new BadRequestException(e.message);
    throw e;
  }
}
