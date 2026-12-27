// src/lib/order-checks.ts — checks the admin confirms before orders move on
//
// 1) Before PENDING → PROCESSING (orders of one shop are merged into one invoice there):
//    a shop may have ordered the same thing twice by mistake.
//      DUPLICATE_ORDER  two orders with exactly the same products and quantities
//      REPEATED         the same product in two or more orders (SAME_QTY when the quantity is equal too)
//    Only orders that will be merged are compared: same delivery day and slot (this run's pending orders + the shop's processing orders).
//    A pair the admin already kept is not shown again; a new order is.
//
// 2) Before PROCESSING → SHIPPED (dispatch): orders whose payable is below the minimum delivery amount
//    (Admin > Settings, ৳500 to start) wait for the admin: ship anyway, keep for later, or cancel.
import type { Prisma } from "@prisma/client";
import { syncOrderStock, recalcOrder, toPaisa } from "./invoice";
import { refreshOffers, releasePersonalOffers } from "./offers";
import { EVERY_ORDER, runWhere, splitByDelivery, type DeliveryRun } from "./delivery-slot";

type Tx = Prisma.TransactionClient;

const orderSelect = {
  id: true,
  userId: true,
  invoiceNo: true,
  orderDate: true,
  deliveryDate: true,
  deliverySlot: true,
  status: true,
  totalAmount: true,
  duplicateReviewed: true,
  customerName: true,
  customerShopName: true,
  customerPhone: true,
  customerAddress: true,
  items: { select: { id: true, productId: true, quantity: true, price: true, product: { select: { name: true } } } },
} as const;

export type ReviewOrder = {
  id: string;
  invoiceNo: string;
  orderDate: Date;
  deliveryDate: Date;
  deliverySlot: string | null;
  status: string;
  total: number;
  /** invoice no of the order this one is an exact copy of */
  duplicateOf: string | null;
  lines: { productId: string; name: string; quantity: number; price: number; flag: "DUPLICATE_ORDER" | "SAME_QTY" | "REPEATED" | null }[];
};
export type ReviewGroup = {
  userId: string;
  customer: { shop: string | null; name: string; phone: string; address: string };
  issues: { duplicateOrders: number; repeatedProducts: number };
  orders: ReviewOrder[];
};

const signature = (items: { productId: string; quantity: number }[]) => {
  const m = new Map<string, number>();
  for (const i of items) m.set(i.productId, (m.get(i.productId) ?? 0) + i.quantity);
  return [...m.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([p, q]) => `${p}:${q}`).join("|");
};

/** Shops whose orders (about to be merged) look like a mistake. Empty = nothing to confirm. */
export async function findDuplicateGroups(tx: Tx, cutoff: Date, run: DeliveryRun = EVERY_ORDER): Promise<ReviewGroup[]> {
  const pendingWhere = { status: "PENDING" as const, orderDate: { lte: cutoff }, ...runWhere(run) };
  const pending = await tx.order.findMany({ where: pendingWhere, select: { userId: true } });
  const users = [...new Set(pending.map((o) => o.userId))];
  if (!users.length) return [];
  const orders = await tx.order.findMany({
    where: { userId: { in: users }, OR: [pendingWhere, { status: "PROCESSING" }] },
    select: orderSelect,
    orderBy: { orderDate: "asc" },
  });
  const byUser = new Map<string, typeof orders>();
  for (const o of orders) byUser.set(o.userId, [...(byUser.get(o.userId) ?? []), o]);

  const groups: ReviewGroup[] = [];
  for (const [userId, list] of [...byUser].flatMap(([id, all]) => splitByDelivery(all).map((g) => [id, g] as const))) {
    if (list.length < 2) continue;
    // a pair counts only if at least one of the two was not kept by the admin before
    const fresh = (a: (typeof list)[number], b: (typeof list)[number]) => !a.duplicateReviewed || !b.duplicateReviewed;

    const dupOf = new Map<string, string>(); // order id → invoice no of the earlier identical order
    // each copy points at the copy just before it (3 copies → the first two are the extra ones)
    for (let i = 0; i < list.length; i++)
      for (let j = i - 1; j >= 0; j--)
        if (fresh(list[i], list[j]) && signature(list[i].items) === signature(list[j].items)) {
          dupOf.set(list[i].id, list[j].invoiceNo);
          break;
        }
    // the earlier copies (these would be cancelled) and every order that is part of a copy
    const extra = new Set<string>([...dupOf.values()].map((inv) => list.find((o) => o.invoiceNo === inv)!.id));
    const inDup = new Set<string>([...dupOf.keys(), ...extra]);

    // the same product in 2+ orders (the extra copies left out: they are handled as duplicates)
    const repeated = new Map<string, Map<string, number>>(); // productId → orderId → qty
    for (const o of list) {
      if (extra.has(o.id)) continue;
      for (const it of o.items) {
        const m = repeated.get(it.productId) ?? new Map<string, number>();
        m.set(o.id, (m.get(o.id) ?? 0) + it.quantity);
        repeated.set(it.productId, m);
      }
    }
    const flagged = new Map<string, "SAME_QTY" | "REPEATED">(); // `${orderId}:${productId}`
    for (const [productId, m] of repeated) {
      if (m.size < 2) continue;
      const ids = [...m.keys()];
      const os = ids.map((id) => list.find((o) => o.id === id)!);
      if (!os.some((o) => !o.duplicateReviewed)) continue;
      const qtys = new Set(m.values());
      for (const id of ids) flagged.set(`${id}:${productId}`, qtys.size === 1 ? "SAME_QTY" : "REPEATED");
    }
    const repeatedProducts = new Set([...flagged.keys()].map((k) => k.split(":")[1])).size;
    if (!dupOf.size && !repeatedProducts) continue;

    const first = list[list.length - 1];
    groups.push({
      userId,
      customer: { shop: first.customerShopName, name: first.customerName, phone: first.customerPhone, address: first.customerAddress },
      issues: { duplicateOrders: dupOf.size, repeatedProducts },
      orders: list.map((o) => ({
        id: o.id,
        invoiceNo: o.invoiceNo,
        orderDate: o.orderDate,
        deliveryDate: o.deliveryDate,
        deliverySlot: o.deliverySlot,
        status: o.status,
        total: o.totalAmount,
        duplicateOf: dupOf.get(o.id) ?? null,
        lines: o.items.map((it) => ({
          productId: it.productId,
          name: it.product.name,
          quantity: it.quantity,
          price: it.price,
          flag: flagged.get(`${o.id}:${it.productId}`) ?? (inDup.has(o.id) ? "DUPLICATE_ORDER" : null),
        })),
      })),
    });
  }
  return groups;
}

/**
 * The admin's answer for one shop's orders of one delivery (orderId = any order of that group; a shop can
 * have two groups when it ordered for the morning and for the evening).
 *   KEEP              all orders are right: merge them as they are
 *   REMOVE_DUPLICATES cancel the earlier copy of an identical order ("Duplicate order"), and take repeated
 *                     products out of the earlier orders (the latest order keeps them). An order left empty is cancelled.
 */
export async function resolveDuplicates(tx: Tx, userId: string, cutoff: Date, action: "KEEP" | "REMOVE_DUPLICATES", orderId?: string) {
  const group = (await findDuplicateGroups(tx, cutoff)).find((g) => g.userId === userId && (!orderId || g.orders.some((o) => o.id === orderId)));
  if (!group) return { cancelled: [] as string[], changed: [] as string[] };
  const ids = group.orders.map((o) => o.id);
  const cancelled: string[] = [];
  const changed: string[] = [];

  if (action === "REMOVE_DUPLICATES") {
    const full = await tx.order.findMany({ where: { id: { in: ids } }, include: { items: true }, orderBy: { orderDate: "asc" } });
    const byId = new Map(full.map((o) => [o.id, o]));
    const cancel = async (o: (typeof full)[number], note: string) => {
      await tx.order.update({ where: { id: o.id }, data: { status: "CANCELLED", statusNote: note } });
      await releasePersonalOffers(tx, o);
      await syncOrderStock(tx, o, { status: o.status, lines: o.items }, { status: "CANCELLED", lines: o.items }, `Cancelled: ${note}`);
      cancelled.push(o.invoiceNo);
    };
    // exact copies: cancel the EARLIER order, keep the later one
    for (const ro of group.orders) {
      if (!ro.duplicateOf) continue;
      const earlier = full.find((o) => o.invoiceNo === ro.duplicateOf);
      if (earlier && !cancelled.includes(earlier.invoiceNo)) await cancel(earlier, `Duplicate order (same as #${ro.invoiceNo})`);
    }
    // repeated products: keep them in the latest order that has them, take them out of the earlier ones
    const repeatedIds = new Set(group.orders.flatMap((o) => o.lines.filter((l) => l.flag === "SAME_QTY" || l.flag === "REPEATED").map((l) => l.productId)));
    for (const productId of repeatedIds) {
      const holders = group.orders.filter((o) => o.lines.some((l) => l.productId === productId && (l.flag === "SAME_QTY" || l.flag === "REPEATED")));
      for (const ro of holders.slice(0, -1)) {
        const o = byId.get(ro.id)!;
        if (cancelled.includes(o.invoiceNo)) continue;
        const after = o.items.filter((it) => it.productId !== productId);
        const name = ro.lines.find((l) => l.productId === productId)!.name;
        if (!after.length) {
          await cancel(o, `Duplicate order (${name} is in #${holders.at(-1)!.invoiceNo})`);
          continue;
        }
        await tx.orderItem.deleteMany({ where: { orderId: o.id, productId } });
        await syncOrderStock(tx, o, { status: o.status, lines: o.items }, { status: o.status, lines: after }, `Duplicate removed: ${name}`);
        const note = [o.statusNote, `Removed ${name} (also in #${holders.at(-1)!.invoiceNo})`].filter(Boolean).join("; ");
        await tx.order.update({ where: { id: o.id }, data: { statusNote: note } });
        o.items = after;
        o.statusNote = note;
        // still PENDING: offers follow the lines that are left
        await refreshOffers(tx, o.id);
        if (!changed.includes(o.invoiceNo)) changed.push(o.invoiceNo);
      }
    }
  }
  // the rest is confirmed: not asked again
  await tx.order.updateMany({ where: { id: { in: ids }, status: { not: "CANCELLED" } }, data: { duplicateReviewed: true } });
  return { cancelled, changed };
}

export type SmallOrder = {
  id: string;
  invoiceNo: string;
  total: number;
  shortBy: number;
  items: number;
  customer: { shop: string | null; name: string; phone: string; address: string; route: string | null };
};

/** Processing orders (ready to ship) below the minimum delivery amount, not yet approved */
export async function findSmallOrders(tx: Tx, minAmount: number, run: DeliveryRun = EVERY_ORDER): Promise<SmallOrder[]> {
  const list = await tx.order.findMany({
    where: { status: "PROCESSING", deliveryCodeId: { not: null }, smallOrderApproved: false, totalAmount: { lt: minAmount }, ...runWhere(run) },
    select: {
      id: true,
      invoiceNo: true,
      totalAmount: true,
      customerName: true,
      customerShopName: true,
      customerPhone: true,
      customerAddress: true,
      deliveryCode: { select: { code: true } },
      _count: { select: { items: true } },
    },
    orderBy: { totalAmount: "asc" },
  });
  return list.map((o) => ({
    id: o.id,
    invoiceNo: o.invoiceNo,
    total: o.totalAmount,
    shortBy: Math.max(0, (toPaisa(minAmount) - toPaisa(o.totalAmount)) / 100),
    items: o._count.items,
    customer: { shop: o.customerShopName, name: o.customerName, phone: o.customerPhone, address: o.customerAddress, route: o.deliveryCode?.code ?? null },
  }));
}
