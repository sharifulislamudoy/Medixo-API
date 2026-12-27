// The customer's bell: "your order was delivered" (→ review popup), reorder reminders, and the offers and
// notices from customer-messages.ts.
import { Prisma } from "@prisma/client";
import { prisma } from "./prisma";
import { emitToUser } from "./realtime";
import { listMessages } from "./customer-messages";

export type NotificationView = {
  id: string;
  type: "ORDER_DELIVERED" | "REORDER_REMINDER" | "OFFER" | "NOTICE";
  title: string;
  body: string;
  orderId: string | null;
  invoiceNo: string | null;
  rating: number | null;
  read: boolean;
  createdAt: Date;
  /** OFFER / NOTICE: page to open */
  link?: string;
  imageUrl?: string | null;
};

const taka = (n: number) =>
  "৳" + n.toLocaleString("en-US", { minimumFractionDigits: n % 1 ? 2 : 0, maximumFractionDigits: 2 });

/**
 * Call AFTER the delivery is saved (outside the transaction). Safe to call twice: one message per order.
 * Never throws: a failed notification must not undo or fail a delivery.
 */
export async function notifyOrderDelivered(orderId: string) {
  try {
    const order = await prisma.order.findUnique({
      where: { id: orderId },
      select: { id: true, userId: true, status: true, invoiceNo: true, totalAmount: true, reviewRating: true },
    });
    if (!order || order.status !== "DELIVERED") return;
    let n;
    try {
      n = await prisma.notification.create({
        data: {
          userId: order.userId,
          type: "ORDER_DELIVERED",
          orderId: order.id,
          title: "Order delivered",
          body: `Invoice ${order.invoiceNo} · ${taka(order.totalAmount)}. How was your experience?`,
        },
      });
    } catch (e) {
      // Already sent for this order (delivered again after an edit)
      if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === "P2002") return;
      throw e;
    }
    const view: NotificationView = {
      id: n.id,
      type: n.type,
      title: n.title,
      body: n.body,
      orderId: order.id,
      invoiceNo: order.invoiceNo,
      rating: order.reviewRating,
      read: false,
      createdAt: n.createdAt,
    };
    await emitToUser(order.userId, "notification", view);
  } catch (e) {
    console.error("notifyOrderDelivered failed", orderId, e);
  }
}

export async function listNotifications(userId: string, take = 20) {
  const [rows, unread, messages] = await Promise.all([
    prisma.notification.findMany({
      where: { userId },
      orderBy: { createdAt: "desc" },
      take,
      include: { order: { select: { invoiceNo: true, reviewRating: true } } },
    }),
    prisma.notification.count({ where: { userId, readAt: null } }),
    // offers and notices must never take the order messages down with them
    listMessages(userId, take).catch((e) => (console.error("listMessages failed", e), { unread: 0, rows: [] })),
  ]);
  const items: NotificationView[] = rows.map((n) => ({
    id: n.id,
    type: n.type,
    title: n.title,
    body: n.body,
    orderId: n.orderId,
    invoiceNo: n.order?.invoiceNo ?? null,
    rating: n.order?.reviewRating ?? null,
    read: !!n.readAt,
    createdAt: n.createdAt,
  }));
  for (const m of messages.rows)
    items.push({
      id: m.id,
      type: m.kind === "NOTICE" ? "NOTICE" : "OFFER",
      title: m.title,
      body: m.body,
      orderId: null,
      invoiceNo: null,
      rating: null,
      read: m.read,
      createdAt: m.createdAt,
      link: m.link,
      imageUrl: m.imageUrl,
    });
  items.sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime());
  return { unread: unread + messages.unread, items: items.slice(0, take) };
}
