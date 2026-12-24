// src/lib/buying.ts
// One buying list at a time (Admin > Buying), shown to suppliers on one fixed link (/supplier).
//
// Who gets the order: CHEAPEST RATE FIRST. Every supplier offers "I can give N boxes at ৳R"
// (R at most the max rate we set). The boxes we need are given to the lowest rate first; the next
// cheapest supplier gets what is left, and so on. Same rate → the earlier offer first.
// Example: need 50. A offers 20 at ৳48, B offers 50 at ৳50 → A gets 20, B gets 30.
// The split is worked out again after every offer or change, so everyone always sees where they stand.
import type { Prisma } from "@prisma/client";

type Tx = Prisma.TransactionClient;

export const LIVE_KEY = "live";

/** Splits one line's need over its offers, cheapest first. Pure: used by the server and the tests. */
export function splitCheapestFirst(
  need: number,
  offers: { id: string; quantity: number; rate: number; at: number; received: number }[],
) {
  // rate in paisa so 49.99 vs 50.00 is compared exactly
  const sorted = [...offers].sort(
    (a, b) => Math.round(a.rate * 100) - Math.round(b.rate * 100) || a.at - b.at || a.id.localeCompare(b.id),
  );
  let left = Math.max(0, need);
  const out = new Map<string, number>();
  for (const o of sorted) {
    let give = Math.min(o.quantity, left);
    // boxes already received from this supplier are never taken away from him
    if (give < o.received) give = Math.min(o.quantity, o.received);
    out.set(o.id, give);
    left = Math.max(0, left - give);
  }
  return out;
}

/** Re-splits one line and saves `allocated` on its offers and `remaining` on the line. */
export async function allocateItem(tx: Tx, itemId: string) {
  const item = await tx.procurementItem.findUniqueOrThrow({
    where: { id: itemId },
    select: {
      requiredQuantity: true,
      // extra boxes from an accepted forecast are never re-split
      offers: {
        where: { extra: false },
        select: {
          id: true,
          quantity: true,
          rate: true,
          createdAt: true,
          allocated: true,
          entries: { where: { exchangeId: null }, select: { quantity: true } },
        },
      },
    },
  });
  const split = splitCheapestFirst(
    item.requiredQuantity,
    item.offers.map((o) => ({
      id: o.id,
      quantity: o.quantity,
      rate: o.rate.toNumber(),
      at: o.createdAt.getTime(),
      received: o.entries.reduce((s, e) => s + (e.quantity ?? 0), 0),
    })),
  );
  let covered = 0; // extras are on top of the need, so they do not count here
  for (const o of item.offers) {
    const a = split.get(o.id) ?? 0;
    covered += a;
    if (a !== o.allocated) await tx.supplierOffer.update({ where: { id: o.id }, data: { allocated: a } });
  }
  await tx.procurementItem.update({
    where: { id: itemId },
    data: { remaining: Math.max(0, item.requiredQuantity - covered) },
  });
}

/** A list whose time is over is closed (no job needed: every read runs this first). */
export async function closeExpired(db: Tx | typeof import("./prisma").prisma) {
  const now = new Date();
  const due = await db.procurement.findMany({
    where: { state: "OPEN", expiresAt: { lte: now } },
    select: { id: true, expiresAt: true },
  });
  for (const b of due)
    await db.procurement.updateMany({
      where: { id: b.id, state: "OPEN" },
      data: { state: "CLOSED", status: false, closedAt: b.expiresAt },
    });
}

/** The list being prepared or open right now (at most one). */
export async function currentList(db: Tx | typeof import("./prisma").prisma) {
  await closeExpired(db);
  return db.procurement.findFirst({ where: { state: { in: ["DRAFT", "OPEN"] } }, orderBy: { createdAt: "desc" } });
}
