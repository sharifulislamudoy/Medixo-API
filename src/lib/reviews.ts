// Customer reviews of a delivered order (1–5 stars + optional comment).
// Saved with plain SQL so the order's updatedAt does not move: "delivered today" counts and the
// delivery app's edit check read updatedAt, and a review is not a change to the order.
import { prisma } from "./prisma";

export class ReviewError extends Error {
  constructor(public status: number, message: string) {
    super(message);
  }
}

async function ownDelivered(userId: string, orderId: string) {
  const order = await prisma.order.findUnique({
    where: { id: orderId },
    select: { id: true, userId: true, status: true, deliveryDate: true },
  });
  if (!order || order.userId !== userId) throw new ReviewError(403, "Forbidden");
  if (order.status !== "DELIVERED") throw new ReviewError(400, "Only a delivered order can be rated");
  return order;
}

/** This order is done; older delivered orders that never showed the popup will not show it either */
async function closeOlder(userId: string, deliveryDate: Date) {
  await prisma.$executeRaw`
    UPDATE "Order" SET "reviewShown" = true
    WHERE "userId" = ${userId} AND "status" = 'DELIVERED' AND "reviewShown" = false AND "deliveryDate" <= ${deliveryDate}`;
}

export async function submitReview(userId: string, orderId: string, ratingIn: unknown, commentIn: unknown) {
  const rating = Number(ratingIn);
  if (!Number.isInteger(rating) || rating < 1 || rating > 5) throw new ReviewError(400, "Rating must be between 1 and 5");
  const comment = typeof commentIn === "string" && commentIn.trim() ? commentIn.trim().slice(0, 1000) : null;
  const order = await ownDelivered(userId, orderId);
  await prisma.$executeRaw`
    UPDATE "Order" SET "reviewShown" = true, "reviewRating" = ${rating}, "reviewComment" = ${comment}, "reviewedAt" = NOW()
    WHERE "id" = ${order.id}`;
  await closeOlder(userId, order.deliveryDate);
  // Rating it counts as having seen its notification
  await prisma.notification.updateMany({ where: { orderId: order.id, readAt: null }, data: { readAt: new Date() } });
}

export async function dismissReview(userId: string, orderId: string) {
  const order = await ownDelivered(userId, orderId);
  await prisma.$executeRaw`UPDATE "Order" SET "reviewShown" = true WHERE "id" = ${order.id}`;
  await closeOlder(userId, order.deliveryDate);
}

export function reviewResponse(e: unknown) {
  if (e instanceof ReviewError) return Response.json({ error: e.message }, { status: e.status });
  console.error(e);
  return Response.json({ error: "Something went wrong" }, { status: 500 });
}
