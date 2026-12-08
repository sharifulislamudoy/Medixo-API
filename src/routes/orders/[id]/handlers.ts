import { getServerSession } from '../../../lib/context';
import { prisma } from '../../../lib/prisma';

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
        await tx.stock.update({
          where: { productId: item.productId },
          data: { quantity: { increment: item.quantity } },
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

    // Calculate stock adjustments and new total
    let newTotal = 0;
    const updates = [];

    for (const reqItem of items) {
      const existing = existingItemsMap.get(reqItem.productId)!;
      const quantityDiff = reqItem.quantity - existing.quantity;

      // Stock update: decrement by difference (negative diff means add back stock)
      if (quantityDiff !== 0) {
        updates.push(
          prisma.stock.update({
            where: { productId: reqItem.productId },
            data: { quantity: { decrement: quantityDiff } }, // if diff positive, stock decreases; if negative, stock increases
          })
        );
      }

      // Update order item quantity and price (keep original price)
      newTotal += existing.price * reqItem.quantity;

      updates.push(
        prisma.orderItem.update({
          where: { id: existing.id },
          data: { quantity: reqItem.quantity },
        })
      );
    }

    // If any item was completely removed (quantity 0), delete it
    const removedItems = order.items.filter(
      (item) => !items.some((ri: any) => ri.productId === item.productId)
    );
    for (const removed of removedItems) {
      // Restore stock for removed item
      updates.push(
        prisma.stock.update({
          where: { productId: removed.productId },
          data: { quantity: { increment: removed.quantity } },
        })
      );
      updates.push(prisma.orderItem.delete({ where: { id: removed.id } }));
    }

    // Update order total
    updates.push(
      prisma.order.update({
        where: { id, updatedAt:order.updatedAt, status:"PENDING" },
        data: { totalAmount: newTotal, updatedAt:new Date(Math.max(Date.now(),order.updatedAt.getTime()+1)) },
      })
    );

    // Execute all updates in a transaction
    await prisma.$transaction(updates);

    return Response.json({ message: 'Order updated successfully' });
  } catch (error) {
    console.error('Error updating order:', error);
    return Response.json({ error: 'Internal server error' }, { status: 500 });
  }
}
