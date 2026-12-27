import { getServerSession } from '../../../../lib/context';
import { mineWhere } from "../../../../lib/rider-orders";
import { prisma } from "../../../../lib/prisma";
import { startOfToday, endOfToday } from "date-fns";

export async function GET() {
  try {
    const session = await getServerSession();
    if (!session?.user || session.user.role !== "DELIVERY_BOY") {
      return Response.json({ error: "Unauthorized" }, { status: 401 });
    }

    // Get delivery boy's assigned delivery code
    const deliveryBoy = await prisma.user.findUnique({
      where: { id: session.user.id },
      select: { id: true, deliveryCodeId: true },
    });

    if (!deliveryBoy) {
      // No delivery code assigned – return zeros
      return Response.json({
        assignedTotal: 0,
        collectedTotal: 0,
        returnedTotal: 0,
        returnedItems: [],
      });
    }

    const todayStart = startOfToday();
    const todayEnd = endOfToday();

    // Fetch all orders assigned to this delivery boy that were updated today
    const orders = await prisma.order.findMany({
      where: {
        AND: [mineWhere(deliveryBoy)],
        updatedAt: {
          gte: todayStart,
          lte: todayEnd,
        },
      },
      include: {
        items: {
          include: {
            product: {
              select: {
                name: true,
                image: true,
              },
            },
          },
        },
      },
    });

    let assignedTotal = 0;
    let collectedTotal = 0;
    let returnedTotal = 0;
    const returnedItemsMap = new Map<
      string,
      {
        productName: string;
        productImage: string;
        totalReturned: number;
        totalValue: number;
      }
    >();

    for (const order of orders) {
      // Compute returned value for this order
      const orderReturnedValue = order.items.reduce(
        (sum, item) => sum + (item.returnedQuantity + item.faultReturnQuantity) * item.price,
        0
      );

      // Add to returned total (all returns today)
      if (orderReturnedValue > 0) {
        returnedTotal += orderReturnedValue;

        // Aggregate per product for the summary
        for (const item of order.items) {
          const back = item.returnedQuantity + item.faultReturnQuantity;
          if (back > 0) {
            const key = item.productId;
            const existing = returnedItemsMap.get(key);
            const value = back * item.price;
            if (existing) {
              existing.totalReturned += back;
              existing.totalValue += value;
            } else {
              returnedItemsMap.set(key, {
                productName: item.product.name,
                productImage: item.product.image,
                totalReturned: back,
                totalValue: value,
              });
            }
          }
        }
      }

      // Assigned total: SHIPPED orders only
      if (order.status === "SHIPPED") {
        assignedTotal += order.totalAmount;
      }

      // Collected total: DELIVERED with PAID payment.
      // totalAmount is already the amount to collect (returns, missing and offer taken out).
      if (order.status === "DELIVERED" && order.paymentStatus === "PAID") {
        collectedTotal += order.totalAmount;
      }

      // Note: DELIVERED with DUE payment do not add to collected,
      // but their returns are already added to returnedTotal above.
    }

    const returnedItems = Array.from(returnedItemsMap.values());

    return Response.json({
      assignedTotal,
      collectedTotal,
      returnedTotal,
      returnedItems,
    });
  } catch (error) {
    console.error("Error fetching cash summary:", error);
    return Response.json(
      { error: "Internal server error" },
      { status: 500 }
    );
  }
}
