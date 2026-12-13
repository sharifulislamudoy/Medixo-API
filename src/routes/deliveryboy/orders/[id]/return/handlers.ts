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
    const { items } = await req.json(); // items: { productId, returnedQuantity }[]

    // Validate input
    if (!items || !Array.isArray(items)) {
      return Response.json({ error: "Invalid items data" }, { status: 400 });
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

    // Fetch order with items
    const order = await prisma.order.findUnique({
      where: { id },
      include: { items: { include: { product: true } } },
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
        { error: "Only SHIPPED orders can be returned" },
        { status: 400 }
      );
    }

    // Validate that all productIds belong to this order and returned quantities are valid
    if (items.some((i:any)=>!i) || new Set(items.map((i:any)=>i.productId)).size !== items.length)
      return Response.json({error:"Each product must appear once"},{status:400});
    const itemMap = new Map(order.items.map(i => [i.productId, i]));
    let allFullyReturned = order.items.every(item => item.quantity === item.returnedQuantity + item.missingQuantity || items.some((line:any) => line.productId === item.productId));

    for (const reqItem of items) {
      const existing = itemMap.get(reqItem.productId);
      if (!existing) {
        return Response.json(
          { error: `Product ${reqItem.productId} is not part of this order` },
          { status: 400 }
        );
      }
      const maxReturnable = existing.quantity - existing.returnedQuantity - existing.missingQuantity;
      if (!Number.isSafeInteger(reqItem.returnedQuantity) || reqItem.returnedQuantity < 0 || reqItem.returnedQuantity > maxReturnable) {
        return Response.json(
          { error: `Invalid returned quantity for product ${existing.product.name}` },
          { status: 400 }
        );
      }
      if (reqItem.returnedQuantity < maxReturnable) {
        allFullyReturned = false; // not fully returned
      }
    }

    // Perform updates in transaction
    await prisma.$transaction(async (tx) => {
      // Claim this version before updating quantities or restoring inventory.
      await tx.order.update({
        where:{id, status:"SHIPPED", deliveryCodeId:deliveryBoy.deliveryCodeId, updatedAt:order.updatedAt},
        data:{updatedAt:new Date(Math.max(Date.now(),order.updatedAt.getTime()+1))}
      });
      for (const reqItem of items) {
        const existing = itemMap.get(reqItem.productId)!;
        if (reqItem.returnedQuantity > 0) {
          // Update order item returned quantity
          await tx.orderItem.update({
            where: { id: existing.id },
            data: {
              returnedQuantity: { increment: reqItem.returnedQuantity },
            },
          });
          // Increment stock
          await moveStock(tx, {
            productId: reqItem.productId,
            change: reqItem.returnedQuantity,
            type: "SELL_RETURN",
            reference: order.invoiceNo,
            party: customerLabel(order),
          });
        }
      }

      // If all items are fully returned, update order status to RETURNED
      if (allFullyReturned) {
        await tx.order.update({
          where: { id },
          data: { status: "RETURNED" },
        });
      }
    });

    return Response.json({ message: "Return processed successfully" });
  } catch (error) {
    if ((error as {code?:string}).code === "P2025") return Response.json({error:"Order changed. Refresh to continue."},{status:409});
    console.error("Error processing return:", error);
    return Response.json({ error: "Internal server error" }, { status: 500 });
  }
}
