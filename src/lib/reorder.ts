// Smart reorder: what a shop buys again and again, and when it usually buys it next.
//
// From the shop's delivered orders of the last 180 days, for every product:
//   orders      on how many different days it was bought
//   usualQty    the usual amount per order (median of what the shop wanted: ordered − its own returns;
//               items we failed to send still count, the shop wanted them)
//   everyDays   the usual gap between two orders (median gap; needs 2+ order days)
//   dueInDays   last order + usual gap − today
// Status: ON_THE_WAY (in an open order now), DUE (gap reached), SOON (≤ 2 days), LATER,
//         OCCASIONAL (bought once, or the habit stopped long ago: never nagged about).
import { prisma } from "./prisma";
import { getAppSettings } from "./offers";
import { emitToUser } from "./realtime";
import { dhakaDayKey } from "./dhaka-time";
import type { NotificationView } from "./notifications";

const DAY = 864e5;
const WINDOW_DAYS = 180;
const OPEN = ["PENDING", "PROCESSING", "SHIPPED"] as const;

export type ReorderStatus = "DUE" | "SOON" | "LATER" | "ON_THE_WAY" | "OCCASIONAL";
export type ReorderItem = {
  productId: string;
  name: string;
  slug: string;
  image: string;
  price: number;
  orderLimit: number;
  mrp: number;
  brand: string | null;
  generic: string | null;
  available: boolean;
  orders: number;
  usualQty: number;
  lastOrdered: Date;
  everyDays: number | null;
  dueInDays: number | null;
  status: ReorderStatus;
};

const median = (xs: number[]) => {
  const s = [...xs].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
};
const dayIndex = (d: Date) => Math.floor((d.getTime() + 6 * 3600e3) / DAY); // Dhaka calendar day

const productSelect = {
  id: true,
  name: true,
  slug: true,
  image: true,
  sellPrice: true,
  mrp: true,
  status: true,
  orderLimit: true,
  brand: { select: { name: true } },
  generic: { select: { name: true } },
} as const;
type P = { id: string; name: string; slug: string; image: string; sellPrice: number; mrp: number; status: boolean; orderLimit: number; brand: { name: string } | null; generic: { name: string } | null };
const view = (p: P) => ({
  productId: p.id,
  name: p.name,
  slug: p.slug,
  image: p.image,
  price: p.sellPrice,
  orderLimit: p.orderLimit,
  mrp: p.mrp,
  brand: p.brand?.name ?? null,
  generic: p.generic?.name ?? null,
  // what the order page accepts
  available: p.status && p.sellPrice > 0,
});

/** The shop's buying habits, most urgent first */
export async function reorderPlan(userId: string, now = new Date()) {
  const since = new Date(now.getTime() - WINDOW_DAYS * DAY);
  const [delivered, open] = await Promise.all([
    prisma.order.findMany({
      where: { userId, status: "DELIVERED", orderDate: { gte: since } },
      select: { orderDate: true, items: { select: { productId: true, quantity: true, returnedQuantity: true, product: { select: productSelect } } } },
    }),
    prisma.orderItem.findMany({ where: { order: { userId, status: { in: [...OPEN] } } }, select: { productId: true } }),
  ]);
  const onTheWay = new Set(open.map((o) => o.productId));

  // product → day → quantity wanted that day
  const perProduct = new Map<string, { product: P; days: Map<number, number>; last: Date }>();
  for (const o of delivered) {
    const d = dayIndex(o.orderDate);
    for (const it of o.items) {
      const wanted = it.quantity - it.returnedQuantity;
      if (wanted <= 0) continue;
      let e = perProduct.get(it.productId);
      if (!e) perProduct.set(it.productId, (e = { product: it.product, days: new Map(), last: o.orderDate }));
      e.days.set(d, (e.days.get(d) ?? 0) + wanted);
      if (o.orderDate > e.last) e.last = o.orderDate;
    }
  }

  const today = dayIndex(now);
  const items: ReorderItem[] = [];
  for (const { product, days, last } of perProduct.values()) {
    const keys = [...days.keys()].sort((a, b) => a - b);
    const gaps = keys.slice(1).map((k, i) => k - keys[i]);
    const everyDays = gaps.length ? Math.max(1, Math.round(median(gaps))) : null;
    const dueInDays = everyDays === null ? null : keys[keys.length - 1] + everyDays - today;
    let status: ReorderStatus;
    if (onTheWay.has(product.id)) status = "ON_THE_WAY";
    else if (everyDays === null) status = "OCCASIONAL";
    // the habit seems to have stopped: do not keep nagging
    else if (dueInDays! < -(2 * everyDays + 14)) status = "OCCASIONAL";
    else if (dueInDays! <= 0) status = "DUE";
    else if (dueInDays! <= 2) status = "SOON";
    else status = "LATER";
    items.push({
      ...view(product),
      orders: keys.length,
      usualQty: Math.max(1, Math.round(median([...days.values()]))),
      lastOrdered: last,
      everyDays,
      dueInDays,
      status,
    });
  }

  const rank: Record<ReorderStatus, number> = { DUE: 0, SOON: 1, LATER: 2, ON_THE_WAY: 3, OCCASIONAL: 4 };
  items.sort(
    (a, b) =>
      rank[a.status] - rank[b.status] ||
      (a.dueInDays ?? 0) - (b.dueInDays ?? 0) ||
      b.orders - a.orders ||
      b.lastOrdered.getTime() - a.lastOrdered.getTime(),
  );
  return items.slice(0, 80);
}

/** One order's lines as they can be ordered today (current price; unavailable ones marked) */
export async function orderAgainItems(userId: string, orderId?: string) {
  const order = await prisma.order.findFirst({
    where: orderId ? { id: orderId, userId } : { userId, status: { in: ["DELIVERED", ...OPEN] } },
    orderBy: { orderDate: "desc" },
    select: {
      id: true,
      invoiceNo: true,
      orderDate: true,
      status: true,
      items: { select: { quantity: true, returnedQuantity: true, product: { select: productSelect } } },
    },
  });
  if (!order) return null;
  const merged = new Map<string, ReturnType<typeof view> & { qty: number }>();
  for (const it of order.items) {
    // what the shop wanted (its own returns left out); a line fully returned is not suggested
    const qty = it.quantity - it.returnedQuantity;
    if (qty <= 0) continue;
    const e = merged.get(it.product.id);
    if (e) e.qty += qty;
    else merged.set(it.product.id, { ...view(it.product), qty });
  }
  return { id: order.id, invoiceNo: order.invoiceNo, orderDate: order.orderDate, status: order.status, items: [...merged.values()] };
}

// ---------------------------------------------------------------- reminders

const REMIND_EVERY_DAYS = 3;

function reminderText(names: string[]) {
  const shown = names.slice(0, 2).join(", ");
  const more = names.length - 2;
  return `${shown}${more > 0 ? ` and ${more} more` : ""} — you usually order ${names.length > 1 ? "these" : "this"} again by now.`;
}

/**
 * Bell message "Time to reorder" for every shop with items due. A shop gets at most one every
 * 3 days, and none if it ordered in the last 24 hours. Safe to run many times.
 * Returns how many shops were reminded.
 */
export async function sendReorderReminders(now = new Date(), opts: { force?: boolean } = {}) {
  const settings = await getAppSettings(prisma);
  if (!settings.reorderReminders && !opts.force) return 0;
  const shops = await prisma.order.findMany({
    where: { status: "DELIVERED", orderDate: { gte: new Date(now.getTime() - WINDOW_DAYS * DAY) }, user: { role: "SHOP_OWNER" } },
    distinct: ["userId"],
    select: { userId: true },
  });
  let sent = 0;
  for (const { userId } of shops) {
    const [recentReminder, recentOrder] = await Promise.all([
      prisma.notification.findFirst({
        where: { userId, type: "REORDER_REMINDER", createdAt: { gte: new Date(now.getTime() - REMIND_EVERY_DAYS * DAY) } },
        select: { id: true },
      }),
      prisma.order.findFirst({ where: { userId, createdAt: { gte: new Date(now.getTime() - DAY) } }, select: { id: true } }),
    ]);
    if (recentReminder || recentOrder) continue;
    const due = (await reorderPlan(userId, now)).filter((i) => i.status === "DUE" && i.available);
    if (!due.length) continue;
    const n = await prisma.notification.create({
      data: { userId, type: "REORDER_REMINDER", title: "Time to reorder", body: reminderText(due.map((d) => d.name)) },
    });
    const payload: NotificationView = { id: n.id, type: n.type, title: n.title, body: n.body, orderId: null, invoiceNo: null, rating: null, read: false, createdAt: n.createdAt };
    await emitToUser(userId, "notification", payload);
    sent++;
  }
  return sent;
}

/** Runs the reminders once a day after 10 am Dhaka time (checked every 15 minutes). */
export function startReorderReminders() {
  let lastDay = "";
  const tick = async () => {
    const now = new Date();
    const day = dhakaDayKey(now);
    const hour = new Date(now.getTime() + 6 * 3600e3).getUTCHours();
    if (day === lastDay || hour < 10 || hour >= 21) return;
    lastDay = day;
    try {
      const n = await sendReorderReminders(now);
      if (n) console.log(`reorder reminders sent to ${n} shop(s)`);
    } catch (e) {
      lastDay = ""; // try again on the next tick
      console.error("reorder reminders failed", e);
    }
  };
  const t = setInterval(tick, 15 * 60e3);
  t.unref?.();
  setTimeout(tick, 60e3).unref?.();
}
