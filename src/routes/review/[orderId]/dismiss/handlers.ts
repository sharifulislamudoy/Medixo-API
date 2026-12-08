import { getServerSession } from '../../../../lib/context';
import { prisma } from "../../../../lib/prisma";

export async function PATCH(
  req: Request,
  { params }: { params: Promise<{ orderId: string }> }
) {
  const session = await getServerSession();
  if (!session?.user?.id) {
    return Response.json({ error: "Unauthorized" }, { status: 401 });
  }

  const { orderId } = await params; // ✅ await here

  // Security: ensure the order belongs to the user
  const order = await prisma.order.findUnique({
    where: { id: orderId },
    select: { userId: true },
  });

  if (!order || order.userId !== session.user.id) {
    return Response.json({ error: "Forbidden" }, { status: 403 });
  }

  // Mark review as shown without rating/comment
  await prisma.order.update({
    where: { id: orderId },
    data: { reviewShown: true },
  });

  return Response.json({ success: true });
}
