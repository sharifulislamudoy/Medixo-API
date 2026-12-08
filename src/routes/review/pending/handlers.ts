import { getServerSession } from '../../../lib/context';
import { prisma } from "../../../lib/prisma";

export async function GET() {
  const session = await getServerSession();
  if (!session?.user?.id) {
    return Response.json({ error: "Unauthorized" }, { status: 401 });
  }

  // Find the first (e.g., most recent) order that is DELIVERED and hasn't shown the review modal
  const order = await prisma.order.findFirst({
    where: {
      userId: session.user.id,
      status: "DELIVERED",
      reviewShown: false,
    },
    orderBy: { deliveryDate: "desc" },
    select: {
      id: true,
      invoiceNo: true,
      deliveryCode: { select: { code: true } },
    },
  });

  return Response.json(order ?? null);
}
