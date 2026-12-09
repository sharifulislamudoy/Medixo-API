import { getServerSession } from "../../../lib/context";
import { prisma } from "../../../lib/prisma";

export async function GET() {
  const session = await getServerSession();

  if (!session || session.user.role !== "ADMIN") {
    return Response.json({ error: "Unauthorized" }, { status: 401 });
  }

  try {
    const orders = await prisma.order.findMany({
      orderBy: { orderDate: "desc" },
      include: {
        items: {
          include: {
            product: {
              select: {
                id: true,
                name: true,
                sku: true,
                image: true,
              },
            },
          },
        },
        deliveryCode: {
          select: { code: true },
        },
      },
    });

    return Response.json({ orders });
  } catch (error) {
    console.error("Error fetching admin orders:", error);
    return Response.json(
      { error: "Failed to fetch orders" },
      { status: 500 }
    );
  }
}