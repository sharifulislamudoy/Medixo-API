import { getServerSession } from '../../../../../lib/context';
import { prisma } from "../../../../../lib/prisma";

export async function GET(
  req: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const session = await getServerSession();
    if (!session?.user || session.user.role !== "ADMIN") {
      return Response.json({ error: "Unauthorized" }, { status: 401 });
    }

    const { id } = await params;

    const order = await prisma.order.findUnique({
      where: { id },
      include: {
        items: {
          where: { OR: [{ returnedQuantity: { gt: 0 } }, { faultReturnQuantity: { gt: 0 } }] },
          include: { product: { select: { name: true, image: true } } },
        },
      },
    });

    if (!order) {
      return Response.json({ error: "Order not found" }, { status: 404 });
    }

    const returnedItems = order.items.map((item) => ({
      productName: item.product.name,
      productImage: item.product.image,
      // customer's own returns + returns caused by our mistake
      returnedQuantity: item.returnedQuantity + item.faultReturnQuantity,
      customerReturned: item.returnedQuantity,
      ourFaultReturned: item.faultReturnQuantity,
      price: item.price,
      total: (Math.round(item.price * 100) * (item.returnedQuantity + item.faultReturnQuantity)) / 100,
    }));

    return Response.json({ returnedItems });
  } catch (error) {
    console.error("Error fetching returned items:", error);
    return Response.json({ error: "Internal server error" }, { status: 500 });
  }
}
