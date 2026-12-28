import { getServerSession } from '../../../lib/context';
import { prisma } from '../../../lib/prisma';
import { recalcOrder, syncOrderStock } from "../../../lib/invoice";
import { refreshOffers, releasePersonalOffers } from "../../../lib/offers";
import { limitResponse, OrderLimitError, orderLimits } from "../../../lib/order-limit";
import { alertSurge } from "../../../lib/telegram";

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
                orderLimit: true,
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

    // Transaction: update order status and give back every box this order holds
    await prisma.$transaction(async (tx) => {
      await tx.order.update({
        where: { id, updatedAt: order.updatedAt, status:'PENDING' },
        data: { status: 'CANCELLED' },
      });
      await syncOrderStock(
        tx,
        order,
        { status: order.status, lines: order.items },
        { status: 'CANCELLED', lines: order.items },
        "Cancelled by customer",
      );
      // one-time personal offers this order used are free again
      await releasePersonalOffers(tx, order);
      await recalcOrder(tx, id);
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

    // Original prices are kept; quantity 0 removes the line
    const removedItems = order.items.filter(
      (item) => !items.some((ri: any) => ri.productId === item.productId && ri.quantity > 0)
    );
    const afterLines = order.items
      .filter((item) => !removedItems.includes(item))
      .map((item) => ({ ...item, quantity: items.find((ri: any) => ri.productId === item.productId)!.quantity }));
    if (!afterLines.length) {
      return Response.json({ error: 'Keep at least one item, or cancel the order' }, { status: 400 });
    }

    // only added boxes are checked: a line above a limit that was lowered later can stay or go down
    const raised = afterLines.filter((l) => l.quantity > existingItemsMap.get(l.productId)!.quantity);

    await prisma.$transaction(async (tx) => {
      if (raised.length) {
        // the same lock as placing an order, so both are counted
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(684001)`;
        const limits = await orderLimits(tx, { userId: order.userId, productIds: raised.map((l) => l.productId), delivery: order, exceptOrderId: id });
        const over = raised.filter((l) => l.quantity > limits.get(l.productId)!.allowed).map((l) => limits.get(l.productId)!);
        if (over.length) throw new OrderLimitError(over);
      }
      // Claim this version first: fails if the order changed or is no longer pending
      await tx.order.update({
        where: { id, updatedAt:order.updatedAt, status:"PENDING" },
        data: { updatedAt:new Date(Math.max(Date.now(),order.updatedAt.getTime()+1)) },
      });
      for (const line of afterLines) {
        await tx.orderItem.update({ where: { id: line.id }, data: { quantity: line.quantity } });
      }
      for (const removed of removedItems) {
        await tx.orderItem.delete({ where: { id: removed.id } });
      }
      await syncOrderStock(
        tx,
        order,
        { status: order.status, lines: order.items },
        { status: order.status, lines: afterLines },
        "Order edited by customer",
      );
      // the order changed: decide its offers again (e.g. it went above or below an offer minimum)
      await refreshOffers(tx, id);
    });

    // boxes the customer added to lines of this order
    const added = afterLines
      .map((l) => ({ productId: l.productId, quantity: l.quantity - existingItemsMap.get(l.productId)!.quantity }))
      .filter((l) => l.quantity > 0);
    await alertSurge(id, added);

    return Response.json({ message: 'Order updated successfully' });
  } catch (error) {
    if (error instanceof OrderLimitError) return limitResponse(error);
    console.error('Error updating order:', error);
    return Response.json({ error: 'Internal server error' }, { status: 500 });
  }
}
