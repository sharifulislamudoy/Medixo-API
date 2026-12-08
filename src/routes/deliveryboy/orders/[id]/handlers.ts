import { getServerSession } from '../../../../lib/context';
import { prisma } from "../../../../lib/prisma";

export async function PATCH(
  req: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const session = await getServerSession();
    if (!session?.user || session.user.role !== "DELIVERY_BOY") {
      return Response.json({ error: "Unauthorized" }, { status: 401 });
    }

    const { id } = await params;
    const { paymentStatus } = await req.json(); // "DUE" or "PAID"

    if (!["DUE", "PAID"].includes(paymentStatus)) {
      return Response.json({ error: "Invalid payment status" }, { status: 400 });
    }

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

    // Fetch the order to ensure it belongs to this delivery boy and is SHIPPED
    const order = await prisma.order.findUnique({
      where: { id },
      select: { deliveryCodeId: true, status: true },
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
        { error: "Only SHIPPED orders can be marked as delivered" },
        { status: 400 }
      );
    }

    // Update status to DELIVERED and set payment status
    const updated = await prisma.order.updateMany({
      where: { id, deliveryCodeId: deliveryBoy.deliveryCodeId, status: "SHIPPED" },
      data: {
        status: "DELIVERED",
        paymentStatus,
      },
    });

    if (!updated.count) return Response.json({error:"Order already updated"},{status:409});
    return Response.json({ message: "Order marked as delivered" });
  } catch (error) {
    console.error("Error marking order delivered:", error);
    return Response.json({ error: "Internal server error" }, { status: 500 });
  }
}
