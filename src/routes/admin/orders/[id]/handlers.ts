import { getServerSession } from '../../../../lib/context';
import { prisma } from '../../../../lib/prisma';
import { moveStock, customerLabel } from "../../../../lib/stock";

// GET single order
export async function GET(
  req: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const session = await getServerSession();
    if (!session?.user || session.user.role !== 'ADMIN') {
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
                sku: true,
              },
            },
          },
        },
      },
    });

    if (!order) {
      return Response.json({ error: 'Order not found' }, { status: 404 });
    }

    return Response.json({ order });
  } catch (error) {
    console.error('Error fetching order:', error);
    return Response.json({ error: 'Internal server error' }, { status: 500 });
  }
}

// PUT – Update order items (edit)
export async function PUT(
  req: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const session = await getServerSession();
    if (!session?.user || session.user.role !== 'ADMIN') {
      return Response.json({ error: 'Unauthorized' }, { status: 401 });
    }

    const { id } = await params;
    const { items } = await req.json(); // items: [{ productId, quantity }]

    if (!items || !Array.isArray(items) || items.length === 0) {
      return Response.json({ error: 'Invalid items data' }, { status: 400 });
    }

    const order = await prisma.order.findUnique({
      where: { id },
      include: { items: true },
    });

    if (!order) {
      return Response.json({ error: 'Order not found' }, { status: 404 });
    }

    await prisma.$transaction(async (tx) => {
      const existingItems = order.items;
      // Net change per product (old quantity vs new quantity) is booked once in stock history
      const netChange = new Map<string, number>();
      for (const existing of existingItems) {
        netChange.set(existing.productId, (netChange.get(existing.productId) || 0) + existing.quantity);
      }

      // Delete all existing order items
      await tx.orderItem.deleteMany({ where: { orderId: id } });

      // Create new items and decrement stock
      let newTotal = 0;
      for (const item of items) {
        const product = await tx.product.findUnique({
          where: { id: item.productId },
          select: { sellPrice: true },
        });
        if (!product) throw new Error(`Product ${item.productId} not found`);

        newTotal += product.sellPrice * item.quantity;

        netChange.set(item.productId, (netChange.get(item.productId) || 0) - item.quantity);

        await tx.orderItem.create({
          data: {
            orderId: id,
            productId: item.productId,
            quantity: item.quantity,
            price: product.sellPrice,
          },
        });
      }

      for (const [productId, change] of netChange) {
        await moveStock(tx, {
          productId,
          change,
          type: "SELL_EDIT",
          reference: order.invoiceNo,
          party: customerLabel(order),
          note: "Order edited by admin",
        });
      }

      // Update order total
      await tx.order.update({
        where: { id },
        data: { totalAmount: newTotal },
      });
    });

    return Response.json({ message: 'Order updated successfully' });
  } catch (error) {
    console.error('Error updating order:', error);
    return Response.json({ error: 'Internal server error' }, { status: 500 });
  }
}

// PATCH – Update status and/or payment status
export async function PATCH(
  req: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const session = await getServerSession();
    if (!session?.user || session.user.role !== 'ADMIN') {
      return Response.json({ error: 'Unauthorized' }, { status: 401 });
    }

    const { id } = await params;
    const { status, paymentStatus } = await req.json();

    const updateData: any = {};
    if (status) updateData.status = status;
    if (paymentStatus) updateData.paymentStatus = paymentStatus;

    await prisma.order.update({
      where: { id },
      data: updateData,
    });

    return Response.json({ message: 'Order status updated' });
  } catch (error) {
    console.error('Error updating order status:', error);
    return Response.json({ error: 'Internal server error' }, { status: 500 });
  }
}

// DELETE – Delete an order and revert stock
export async function DELETE(
  req: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const session = await getServerSession();
    if (!session?.user || session.user.role !== 'ADMIN') {
      return Response.json({ error: 'Unauthorized' }, { status: 401 });
    }

    const { id } = await params;

    await prisma.$transaction(async (tx) => {
      // Get order items to revert stock
      const order = await tx.order.findUnique({
        where: { id },
        include: { items: true },
      });

      if (!order) throw new Error('Order not found');

      // Put back only what is still out: returned and missing quantities were restocked already
      for (const item of order.items) {
        await moveStock(tx, {
          productId: item.productId,
          change: item.quantity - item.returnedQuantity - item.missingQuantity,
          type: "SELL_CANCEL",
          reference: order.invoiceNo,
          party: customerLabel(order),
          note: "Order deleted by admin",
        });
      }

      // Delete order (cascades to order items if schema has onDelete: Cascade)
      await tx.order.delete({ where: { id } });
    });

    return Response.json({ message: 'Order deleted successfully' });
  } catch (error) {
    console.error('Error deleting order:', error);
    return Response.json({ error: 'Internal server error' }, { status: 500 });
  }
}
