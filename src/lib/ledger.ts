// src/lib/ledger.ts — one shop's money statement (khata), oldest first, with a running balance.
//   + an invoice delivered (what the shop owes for it)
//   − every payment: who took it (delivery man at the door / admin), how (cash, bank, office), for which order
// The last balance is exactly the shop's due (payments.ts rule: delivered totals − payments).
// An invoice changed after delivery (e.g. a late return) shows its current amount.
import type { Prisma } from "@prisma/client";
import { toPaisa, toTaka } from "./invoice";

type Db = Prisma.TransactionClient | typeof import("./prisma").prisma;

export type LedgerEntry = {
  at: Date;
  kind: "INVOICE" | "PAYMENT";
  /** what happened, in plain words */
  title: string;
  /** who took / recorded the money (payments) */
  by: string | null;
  invoiceNo: string | null;
  note: string | null;
  /** + owes more, − paid */
  amount: number;
  balance: number;
  /** payment: how much paid this invoice / older dues (worked out with the same rule as the dues) */
  method?: string;
};

const METHOD: Record<string, string> = { CASH: "Cash", BANK: "Bank", OPENING: "Before tracking", MOBILE: "Mobile banking" };

export async function customerLedger(db: Db, userId: string) {
  const [orders, payments] = await Promise.all([
    db.order.findMany({
      where: { userId, status: "DELIVERED" },
      select: { id: true, invoiceNo: true, totalAmount: true, deliveredAt: true, updatedAt: true },
    }),
    db.payment.findMany({
      where: { userId },
      select: { id: true, amount: true, method: true, note: true, createdAt: true, collectedById: true, recordedById: true, order: { select: { invoiceNo: true } } },
    }),
  ]);
  const people = new Map(
    (
      await db.user.findMany({
        where: { id: { in: [...new Set(payments.flatMap((p) => [p.collectedById, p.recordedById]).filter((x): x is string => !!x))] } },
        select: { id: true, name: true, role: true },
      })
    ).map((u) => [u.id, u]),
  );
  const name = (id: string | null) => (id ? people.get(id)?.name ?? "someone" : null);

  const rows: (Omit<LedgerEntry, "balance"> & { order: number })[] = [
    ...orders.map((o) => ({
      at: o.deliveredAt ?? o.updatedAt,
      order: 0, // an invoice comes before the money taken for it at the same moment
      kind: "INVOICE" as const,
      title: `Invoice #${o.invoiceNo} delivered`,
      by: null,
      invoiceNo: o.invoiceNo,
      note: null,
      amount: o.totalAmount,
    })),
    ...payments.map((p) => {
      const atDoor = !p.recordedById && !!p.collectedById;
      const rider = name(p.collectedById);
      const admin = name(p.recordedById);
      let title: string;
      let by: string | null;
      if (p.method === "OPENING") {
        title = "Marked paid before payment tracking started";
        by = admin;
      } else if (atDoor) {
        title = "Paid to the delivery man at delivery";
        by = rider;
      } else if (p.method === "BANK") {
        title = "Paid by bank";
        by = admin ? `recorded by ${admin}` : null;
      } else if (p.collectedById && p.collectedById !== p.recordedById && people.get(p.collectedById)?.role === "DELIVERY_BOY") {
        title = "Cash brought to the office by the delivery man";
        by = `${rider} · recorded by ${admin}`;
      } else {
        title = "Paid at the office";
        by = admin ? `received by ${admin}` : null;
      }
      return {
        at: p.createdAt,
        order: 1,
        kind: "PAYMENT" as const,
        title,
        by,
        invoiceNo: p.order?.invoiceNo ?? null,
        note: p.note,
        amount: -p.amount,
        method: METHOD[p.method] ?? p.method,
      };
    }),
  ].sort((a, b) => a.at.getTime() - b.at.getTime() || a.order - b.order);

  let bal = 0;
  const entries: LedgerEntry[] = rows.map(({ order: _o, ...r }) => {
    bal += toPaisa(r.amount);
    return { ...r, amount: toTaka(toPaisa(r.amount)), balance: toTaka(bal) };
  });
  return {
    entries,
    totals: {
      billed: toTaka(entries.filter((e) => e.kind === "INVOICE").reduce((s, e) => s + toPaisa(e.amount), 0)),
      paid: toTaka(-entries.filter((e) => e.kind === "PAYMENT").reduce((s, e) => s + toPaisa(e.amount), 0)),
      due: toTaka(bal),
    },
  };
}
