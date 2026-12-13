import { getServerSession } from '../../../../../lib/context';
import { prisma } from "../../../../../lib/prisma";
import { moveStock, customerLabel } from "../../../../../lib/stock";

export async function POST(
  req: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const session = await getServerSession();
    if (!session?.user || session.user.role !== "DELIVERY_BOY") {
      return Response.json({ error: "Unauthorized" }, { status: 401 });
    }

    const { id } = await params;

    // Get delivery boy's assigned delivery code
    const deliveryBoy = await prisma.user.findUnique({
      where: { id: session.user.id },
      select: { deliveryCodeId: true },
    });

    if (!deliveryBoy?.deliveryCodeId) {
      return Response.json(
        { error: "You are not assigned to any delivery code" },
        { status: 403 }
      );
    }

    // Fetch order with items
    const order = await prisma.order.findUnique({
      where: { id },
      include: { items: true },
    });

    if (!order) {
      return Response.json({ error: "Order not found" }, { status: 404 });
    }

    if (order.deliveryCodeId !== deliveryBoy.deliveryCodeId) {
      return Response.json(
        { error: "This order is not assigned to you" },
        { status: 403 }
      );
    }

    if (order.status !== "SHIPPED") {
      return Response.json(
        { error: "Only SHIPPED orders can be fully returned" },
        { status: 400 }
      );
    }

    // Check if any items have already been partially returned
    // If yes, we can still do a full return by returning the remaining quantities.
    // We'll set returnedQuantity = quantity for each item.

    await prisma.$transaction(async (tx) => {
      // Claim this version before updating quantities or restoring inventory.
      await tx.order.update({
        where:{id, status:"SHIPPED", deliveryCodeId:deliveryBoy.deliveryCodeId, updatedAt:order.updatedAt},
        data:{updatedAt:new Date(Math.max(Date.now(),order.updatedAt.getTime()+1))}
      });
      for (const item of order.items) {
        const alreadyReturned = item.returnedQuantity;
        const toReturn = item.quantity - alreadyReturned - item.missingQuantity;
        if (toReturn > 0) {
          await tx.orderItem.update({
            where: { id: item.id },
            data: {
              returnedQuantity: { increment: toReturn },
            },
          });
          await moveStock(tx, {
            productId: item.productId,
            change: toReturn,
            type: "SELL_RETURN",
            reference: order.invoiceNo,
            party: customerLabel(order),
            note: "Full order returned",
          });
        }
      }

      // Update order status to RETURNED
      await tx.order.update({
        where: { id },
        data: { status: "RETURNED" },
      });
    });

    return Response.json({ message: "Order fully returned" });
  } catch (error) {
    if ((error as {code?:string}).code === "P2025") return Response.json({error:"Order changed. Refresh to continue."},{status:409});
    console.error("Error in full return:", error);
    return Response.json({ error: "Internal server error" }, { status: 500 });
  }
}
