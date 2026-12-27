import { getServerSession } from '../../../lib/context';
import { mineWhere } from "../../../lib/rider-orders";
import { prisma } from "../../../lib/prisma";

export async function GET() {
  try {
    const session = await getServerSession();
    if (!session?.user || session.user.role !== "DELIVERY_BOY") {
      return Response.json({ error: "Unauthorized" }, { status: 401 });
    }

    const deliveryBoy = await prisma.user.findUnique({
      where: { id: session.user.id },
      select: { id: true, deliveryCodeId: true },
    });

    if (!deliveryBoy) {
      return Response.json({ orders: [] });
    }

    const orders = await prisma.order.findMany({
      where: {
        AND: [mineWhere(deliveryBoy)],
        status: "SHIPPED",
      },
      orderBy: { orderDate: "desc" },
      select: {
        id: true,
        invoiceNo: true,
        orderDate: true,
        customerName: true,
        customerPhone: true,
        customerAddress: true,
        totalAmount: true,
        status: true,
      },
    });

    return Response.json({ orders });
  } catch (error) {
    console.error("Error fetching delivery orders:", error);
    return Response.json({ error: "Internal server error" }, { status: 500 });
  }
}
