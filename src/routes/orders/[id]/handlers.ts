import { getServerSession } from '../../../lib/context';
import { prisma } from '../../../lib/prisma';
import { moveStock, customerLabel } from "../../../lib/stock";

// GET order details
export async function GET(
  req: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const session = await getServerSession();
    if (!session?.user?.id) {
      return Response.json({ error: 'Unauthorized' }, { status: 401 });
    }

    const { id } = await params;

    const order = await prisma.order.findUnique({
      where: { id },
      include: {
        items: {
          include: {
            product: {
              select: {
                id: true,
                name: true,
                image: true,
              },
            },
          },
        },
      },
    });

    if (!order) {
      return Response.json({ error: 'Order not found' }, { status: 404 });
    }

    if (order.userId !== session.user.id) {
      return Response.json({ error: 'Forbidden' }, { status: 403 });
    }

    return Response.json({ order });
  } catch (error) {
    console.error('Error fetching order:', error);
    return Response.json({ error: 'Internal server error' }, { status: 500 });
  }
}

// PATCH: Cancel order (only if PENDING)
export async function PATCH(
  req: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const session = await getServerSession();
    if (!session?.user?.id) {
      return Response.json({ error: 'Unauthorized' }, { status: 401 });
    }

    const { id } = await params;

    // Fetch order with items
    const order = await prisma.order.findUnique({
      where: { id },
      include: { items: true },
    });

    if (!order) {
      return Response.json({ error: 'Order not found' }, { status: 404 });
    }

    if (order.userId !== session.user.id) {
      return Response.json({ error: 'Forbidden' }, { status: 403 });
    }

    if (order.status !== 'PENDING') {
      return Response.json(
        { error: 'Only pending orders can be cancelled' },
        { status: 400 }
      );
    }

    // Transaction: update order status and restore stock
    await prisma.$transaction(async (tx) => {
      // Update order status
      await tx.order.update({
        where: { id, updatedAt: order.updatedAt, status:'PENDING' },
        data: { status: 'CANCELLED' },
      });

      // Restore stock for each item
      for (const item of order.items) {
        await moveStock(tx, {
          productId: item.productId,
          change: item.quantity,
          type: "SELL_CANCEL",
          reference: order.invoiceNo,
          party: customerLabel(order),
          note: "Cancelled by customer",
        });
      }
    });

    return Response.json({ message: 'Order cancelled successfully' });
  } catch (error) {
    console.error('Error cancelling order:', error);
    return Response.json({ error: 'Internal server error' }, { status: 500 });
  }
}

// PUT: Edit items in a pending order
export async function PUT(
  req: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const session = await getServerSession();
    if (!session?.user?.id) {
      return Response.json({ error: 'Unauthorized' }, { status: 401 });
    }

    const { id } = await params;
    const { items } = await req.json(); // items: [{ productId, quantity }]

    // Validate input
    if (!Array.isArray(items) || !items.length || items.some(i=>!i) || new Set(items.map(i=>i.productId)).size !== items.length) {
      return Response.json({ error: 'Invalid items data' }, { status: 400 });
    }

    // Fetch order with current items
    const order = await prisma.order.findUnique({
      where: { id },
      include: { items: { include: { product: true } } },
    });

    if (!order) {
      return Response.json({ error: 'Order not found' }, { status: 404 });
    }

    if (order.userId !== session.user.id) {
      return Response.json({ error: 'Forbidden' }, { status: 403 });
    }

    if (order.status !== 'PENDING') {
      return Response.json(
        { error: 'Only pending orders can be edited' },
        { status: 400 }
      );
    }

    // Build map of existing items by productId
    const existingItemsMap = new Map(
      order.items.map((item) => [item.productId, item])
    );

    // Validate that all productIds in request belong to this order
    for (const reqItem of items) {
      if (!existingItemsMap.has(reqItem.productId)) {
        return Response.json(
          { error: `Product ${reqItem.productId} is not part of this order` },
          { status: 400 }
        );
      }
      if (reqItem.quantity < 0 || !Number.isInteger(reqItem.quantity)) {
        return Response.json(
          { error: 'Quantity must be a non‑negative integer' },
          { status: 400 }
        );
      }
    }

    // New total (original prices are kept)
    let newTotal = 0;
    for (const reqItem of items) {
      newTotal += existingItemsMap.get(reqItem.productId)!.price * reqItem.quantity;
    }
    const removedItems = order.items.filter(
      (item) => !items.some((ri: any) => ri.productId === item.productId)
    );
    const party = customerLabel(order);

    await prisma.$transaction(async (tx) => {
      // Claim this version first: fails if the order changed or is no longer pending
      await tx.order.update({
        where: { id, updatedAt:order.updatedAt, status:"PENDING" },
        data: { totalAmount: newTotal, updatedAt:new Date(Math.max(Date.now(),order.updatedAt.getTime()+1)) },
      });

      for (const reqItem of items) {
        const existing = existingItemsMap.get(reqItem.productId)!;
        const quantityDiff = reqItem.quantity - existing.quantity;
        // More quantity takes stock, less quantity gives it back
        await moveStock(tx, {
          productId: reqItem.productId,
          change: -quantityDiff,
          type: "SELL_EDIT",
          reference: order.invoiceNo,
          party,
          note: "Order edited by customer",
        });
        await tx.orderItem.update({
          where: { id: existing.id },
          data: { quantity: reqItem.quantity },
        });
      }

      // Items removed from the order go back to stock
      for (const removed of removedItems) {
        await moveStock(tx, {
          productId: removed.productId,
          change: removed.quantity,
          type: "SELL_EDIT",
          reference: order.invoiceNo,
          party,
          note: "Removed from order by customer",
        });
        await tx.orderItem.delete({ where: { id: removed.id } });
      }
    });

    return Response.json({ message: 'Order updated successfully' });
  } catch (error) {
    console.error('Error updating order:', error);
    return Response.json({ error: 'Internal server error' }, { status: 500 });
  }
}
