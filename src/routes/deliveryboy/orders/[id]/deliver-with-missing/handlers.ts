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
    const { items } = await req.json(); // items: { productId, missingQuantity }[]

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
        { error: "Only SHIPPED orders can record missing items" },
        { status: 400 }
      );
    }

    // Validate items
    if (items.some((i:any)=>!i) || new Set(items.map((i:any)=>i.productId)).size !== items.length)
      return Response.json({error:"Each product must appear once"},{status:400});
    const itemMap = new Map(order.items.map(i => [i.productId, i]));
    for (const reqItem of items) {
      const existing = itemMap.get(reqItem.productId);
      if (!existing) {
        return Response.json(
          { error: `Product ${reqItem.productId} is not part of this order` },
          { status: 400 }
        );
      }
      const maxMissing = existing.quantity - existing.returnedQuantity - existing.missingQuantity;
      if (!Number.isSafeInteger(reqItem.missingQuantity) || reqItem.missingQuantity < 0 || reqItem.missingQuantity > maxMissing) {
        return Response.json(
          { error: `Invalid missing quantity for product ${existing.product.name}` },
          { status: 400 }
        );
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
        if (reqItem.missingQuantity > 0) {
          const existing = itemMap.get(reqItem.productId)!;
          // Update missing quantity on the order item
          await tx.orderItem.update({
            where: { id: existing.id },
            data: {
              missingQuantity: { increment: reqItem.missingQuantity },
            },
          });
          // Return the missing quantity to stock (since it wasn't actually shipped)
          await moveStock(tx, {
            productId: reqItem.productId,
            change: reqItem.missingQuantity,
            type: "MISSING",
            reference: order.invoiceNo,
            party: customerLabel(order),
            note: "Missing at delivery",
          });
        }
      }
      // NOTE: Order status remains SHIPPED – delivery boy will deliver later
    });

    return Response.json({ message: "Missing items recorded" });
  } catch (error) {
    if ((error as {code?:string}).code === "P2025") return Response.json({error:"Order changed. Refresh to continue."},{status:409});
    console.error("Error recording missing items:", error);
    return Response.json({ error: "Internal server error" }, { status: 500 });
  }
}
