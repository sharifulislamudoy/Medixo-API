// src/lib/money-flow.ts — actual sale: what the shops really paid for, day by day.
//
//   actual sale = delivered (returns, missing and discounts already out) − what is still due on it
//                 + older dues paid in the period
//
// Worked out per shop from two running totals:
//   billed = its delivered invoices so far        paid = its payments so far (cash, bank, before-tracking)
//   settled = the smaller of the two              due  = billed − paid, never below 0
//   advance = paid − billed, never below 0
// A day's actual sale is how much "settled" grew that day. So a due paid tomorrow is tomorrow's actual sale,
// and an advance counts only when the goods are delivered. Always, for every day and for the whole period:
//   delivered net sale = actual sale + growth of dues        payments = actual sale + growth of advances
// An invoice changed after delivery counts with its current amount on its delivery day (same as lib/pnl.ts).
// All money in paisa.
import { prisma } from "./prisma";

type Row = { userId: string; day: string; amount: bigint };
export type FlowEvent = { userId: string; day: string; billed: number; paid: number };

export function moneyFlowOf(events: FlowEvent[], fromKey: string) {
  const shops = new Map<string, Map<string, { billed: number; paid: number }>>();
  for (const e of events) {
    let s = shops.get(e.userId);
    if (!s) shops.set(e.userId, (s = new Map()));
    const d = s.get(e.day) ?? { billed: 0, paid: 0 };
    d.billed += e.billed;
    d.paid += e.paid;
    s.set(e.day, d);
  }
  const daily = new Map<string, number>();
  const T = { actualSale: 0, dueAdded: 0, dueCollected: 0, advanceChange: 0 };
  for (const days of shops.values()) {
    let billed = 0;
    let paid = 0;
    let start: number | null = null; // billed − paid when the period starts
    for (const day of [...days.keys()].sort()) {
      if (day >= fromKey && start === null) start = billed - paid;
      const before = Math.min(billed, paid);
      const d = days.get(day)!;
      billed += d.billed;
      paid += d.paid;
      if (day >= fromKey) {
        const grew = Math.min(billed, paid) - before;
        daily.set(day, (daily.get(day) ?? 0) + grew);
        T.actualSale += grew;
      }
    }
    if (start === null) continue; // nothing happened in the period
    const end = billed - paid;
    const due = Math.max(0, end) - Math.max(0, start);
    if (due > 0) T.dueAdded += due;
    else T.dueCollected -= due;
    T.advanceChange += Math.max(0, -end) - Math.max(0, -start);
  }
  return { ...T, daily };
}

/** fromKey: first Dhaka day of the period; to: its end (exclusive) as a real moment */
export async function moneyFlow(fromKey: string, to: Date) {
  const [billed, paid] = await Promise.all([
    prisma.$queryRaw<Row[]>`
      SELECT "userId", to_char(COALESCE("deliveredAt", "updatedAt") + interval '6 hours', 'YYYY-MM-DD') AS day,
             SUM(ROUND("totalAmount"::numeric * 100))::bigint AS amount
      FROM "Order" WHERE status = 'DELIVERED' AND COALESCE("deliveredAt", "updatedAt") < ${to}
      GROUP BY 1, 2`,
    prisma.$queryRaw<Row[]>`
      SELECT "userId", to_char("createdAt" + interval '6 hours', 'YYYY-MM-DD') AS day,
             SUM(ROUND(amount::numeric * 100))::bigint AS amount
      FROM "Payment" WHERE "createdAt" < ${to}
      GROUP BY 1, 2`,
  ]);
  return moneyFlowOf(
    [
      ...billed.map((r) => ({ userId: r.userId, day: r.day, billed: Number(r.amount), paid: 0 })),
      ...paid.map((r) => ({ userId: r.userId, day: r.day, billed: 0, paid: Number(r.amount) })),
    ],
    fromKey,
  );
}
