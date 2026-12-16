import { getServerSession } from '../../../lib/context';
import { prisma } from "../../../lib/prisma";

// The review popup on page load: the most recently delivered order that has not been rated or skipped.
// "Most recently delivered" = newest delivered notification (deliveryDate is the planned day, not when it arrived).
export async function GET() {
  const session = await getServerSession();
  if (!session?.user?.id) {
    return Response.json({ error: "Unauthorized" }, { status: 401 });
  }
  const select = {
    id: true,
    invoiceNo: true,
    totalAmount: true,
    deliveryCode: { select: { code: true } },
  } as const;

  const latest = await prisma.notification.findFirst({
    where: {
      userId: session.user.id,
      type: "ORDER_DELIVERED",
      order: { status: "DELIVERED", reviewShown: false },
    },
    orderBy: { createdAt: "desc" },
    select: { order: { select } },
  });
  if (latest?.order) return Response.json(latest.order);

  // Delivered before notifications existed
  const order = await prisma.order.findFirst({
    where: { userId: session.user.id, status: "DELIVERED", reviewShown: false },
    orderBy: { deliveryDate: "desc" },
    select,
  });
  return Response.json(order ?? null);
}
