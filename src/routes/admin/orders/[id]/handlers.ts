import { notifyOrderDelivered } from "../../../../lib/notifications";
import type { OrderStatus } from '@prisma/client';
import { getServerSession } from '../../../../lib/context';
import { prisma } from '../../../../lib/prisma';
import {
  InvoiceError,
  assertLine,
  calcInvoice,
  cleanMoney,
  keptQty,
  recalcOrder,
  syncOrderStock,
  termsOf,
} from '../../../../lib/invoice';
import { applyProcessingOffer, getAppSettings, refreshOffers, releasePersonalOffers } from '../../../../lib/offers';
import { customerAccount, lockCustomer, paidPerOrder, syncPaymentStatus } from '../../../../lib/payments';

const STATUSES: OrderStatus[] = ['PENDING', 'PROCESSING', 'SHIPPED', 'DELIVERED', 'CANCELLED', 'RETURNED'];

async function admin() {
  const session = await getServerSession();
  return session?.user?.role === 'ADMIN';
}

function fail(error: unknown, fallback: string) {
  if (error instanceof InvoiceError) return Response.json({ error: error.message }, { status: 400 });
  if ((error as { code?: string }).code === 'P2025')
    return Response.json({ error: 'Order changed. Refresh to continue.' }, { status: 409 });
  console.error(fallback, error);
  return Response.json({ error: fallback }, { status: 500 });
}

// GET single order (with the money breakdown)
export async function GET(
  req: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    if (!(await admin())) return Response.json({ error: 'Unauthorized' }, { status: 401 });
    const { id } = await params;

    const order = await prisma.order.findUnique({
      where: { id },
      include: {
        items: {
          include: { product: { select: { id: true, name: true, image: true, sku: true } } },
        },
      },
    });
    if (!order) return Response.json({ error: 'Order not found' }, { status: 404 });

    // paid / due of this order (payments clear the oldest delivered orders first)
    const [paidMap, account] = await Promise.all([paidPerOrder(prisma, order.userId), customerAccount(prisma, order.userId)]);
    return Response.json({
      order,
      invoice: calcInvoice(order.items, termsOf(order)),
      payment: { paid: paidMap.get(order.id) ?? 0, customerDue: account.due },
    });
  } catch (error) {
    return fail(error, 'Internal server error');
  }
}

type EditLine = {
  productId: string;
  quantity: number;
  shortQuantity?: number;
  missingQuantity?: number;
  returnedQuantity?: number;
  faultReturnQuantity?: number;
};

/**
 * PUT – Edit the invoice.
 * body: { items: EditLine[], preview?: boolean }
 *  - existing lines keep the price the customer ordered at
 *  - new products take today's price
 *  - "not found" (short), missing and returns are recorded per line, so the offer and stock stay correct
 *  - preview: true only calculates (nothing is saved)
 */
export async function PUT(
  req: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    if (!(await admin())) return Response.json({ error: 'Unauthorized' }, { status: 401 });
    const { id } = await params;
    const { items, preview } = (await req.json()) as { items: EditLine[]; preview?: boolean };

    if (!Array.isArray(items) || items.length === 0 || items.some((i) => !i || typeof i.productId !== 'string'))
      return Response.json({ error: 'Order must have at least one item' }, { status: 400 });
    if (new Set(items.map((i) => i.productId)).size !== items.length)
      return Response.json({ error: 'Each product must appear once' }, { status: 400 });

    const order = await prisma.order.findUnique({
      where: { id },
      include: { items: { include: { product: { select: { name: true } } } } },
    });
    if (!order) return Response.json({ error: 'Order not found' }, { status: 404 });
    if (order.status === 'CANCELLED')
      return Response.json({ error: 'Cancelled orders cannot be edited' }, { status: 400 });

    const existing = new Map(order.items.map((i) => [i.productId, i]));
    const newIds = items.map((i) => i.productId).filter((pid) => !existing.has(pid));
    const newProducts = await prisma.product.findMany({
      where: { id: { in: newIds } },
      select: { id: true, name: true, sellPrice: true, costPrice: true },
    });
    const productMap = new Map(newProducts.map((p) => [p.id, p]));

    const afterLines = items.map((i) => {
      const old = existing.get(i.productId);
      const product = productMap.get(i.productId);
      if (!old && !product) throw new InvoiceError(`Product ${i.productId} not found`);
      const line = {
        id: old?.id,
        productId: i.productId,
        name: old?.product.name ?? product!.name,
        quantity: Number(i.quantity),
        price: old ? old.price : cleanMoney(product!.sellPrice), // never re-price an existing line
        costPrice: old ? old.costPrice : cleanMoney(product!.costPrice),
        shortQuantity: Number(i.shortQuantity ?? old?.shortQuantity ?? 0),
        missingQuantity: Number(i.missingQuantity ?? old?.missingQuantity ?? 0),
        returnedQuantity: Number(i.returnedQuantity ?? old?.returnedQuantity ?? 0),
        faultReturnQuantity: Number(i.faultReturnQuantity ?? old?.faultReturnQuantity ?? 0),
        // a personal product offer stays on its line; a line added now has none
        extraDiscountPercent: old?.extraDiscountPercent ?? 0,
      };
      assertLine(line, line.name);
      return line;
    });

    const before = calcInvoice(order.items, termsOf(order));
    const after = calcInvoice(afterLines, termsOf(order));
    if (preview) return Response.json({ before, invoice: after });

    await prisma.$transaction(async (tx) => {
      // Claim this version first: a second admin or the delivery man changing it at the same time gets a 409
      await tx.order.update({
        where: { id, updatedAt: order.updatedAt },
        data: { updatedAt: new Date(Math.max(Date.now(), order.updatedAt.getTime() + 1)) },
      });
      const keep = new Set(afterLines.filter((l) => l.id).map((l) => l.id!));
      await tx.orderItem.deleteMany({ where: { orderId: id, id: { notIn: [...keep] } } });
      for (const l of afterLines) {
        const data = {
          quantity: l.quantity,
          shortQuantity: l.shortQuantity,
          missingQuantity: l.missingQuantity,
          returnedQuantity: l.returnedQuantity,
          faultReturnQuantity: l.faultReturnQuantity,
        };
        if (l.id) await tx.orderItem.update({ where: { id: l.id }, data });
        else
          await tx.orderItem.create({
            data: { ...data, orderId: id, productId: l.productId, price: l.price, costPrice: l.costPrice },
          });
      }
      await syncOrderStock(
        tx,
        order,
        { status: order.status, lines: order.items },
        { status: order.status, lines: afterLines },
        'Invoice edited by admin',
      );
      // still PENDING: the offers follow the new lines (later the processed terms stay, see lib/offers.ts)
      if (order.status === 'PENDING') await refreshOffers(tx, id);
      else await recalcOrder(tx, id);
      await lockCustomer(tx, order.userId);
      await syncPaymentStatus(tx, order.userId);
    });

    // A delivered order that got smaller may leave the customer paid in advance
    const { due } = await customerAccount(prisma, order.userId);
    return Response.json({
      message: 'Order updated successfully',
      before,
      invoice: after,
      customerDue: due,
      // money the customer has paid beyond everything delivered: give back, or keep as advance
      refund: due < 0 ? -due : 0,
    });
  } catch (error) {
    return fail(error, 'Internal server error');
  }
}

// PATCH – Update status and/or payment status (stock follows the status)
export async function PATCH(
  req: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    if (!(await admin())) return Response.json({ error: 'Unauthorized' }, { status: 401 });
    const { id } = await params;
    // paymentStatus is no longer set by hand: it follows the customer's payments (Admin > Customers)
    const { status } = await req.json();

    if (status !== undefined && !STATUSES.includes(status))
      return Response.json({ error: 'Invalid status' }, { status: 400 });

    const order = await prisma.order.findUnique({ where: { id }, include: { items: true } });
    if (!order) return Response.json({ error: 'Order not found' }, { status: 404 });

    await prisma.$transaction(async (tx) => {
      await tx.order.update({
        where: { id, updatedAt: order.updatedAt },
        data: {
          status: status ?? undefined,
          ...(status && status !== order.status ? { deliveredAt: status === 'DELIVERED' ? new Date() : null } : {}),
          updatedAt: new Date(Math.max(Date.now(), order.updatedAt.getTime() + 1)),
        },
      });
      if (!status || status === order.status) return;

      let afterLines = order.items;
      // RETURNED from the admin panel = the customer sent everything back
      if (status === 'RETURNED') {
        afterLines = order.items.map((l) => ({ ...l, returnedQuantity: l.returnedQuantity + keptQty(l) }));
        for (const l of afterLines) {
          await tx.orderItem.update({ where: { id: l.id }, data: { returnedQuantity: l.returnedQuantity } });
        }
      }
      // Leaving PENDING by hand gets the same offer rule as processing
      if (order.status === 'PENDING' && status !== 'CANCELLED')
        await applyProcessingOffer(tx, order, await getAppSettings(tx));
      // a cancelled order gives its one-time personal offers back
      if (status === 'CANCELLED' && order.status !== 'CANCELLED') await releasePersonalOffers(tx, order);
      await syncOrderStock(
        tx,
        order,
        { status: order.status, lines: order.items },
        { status, lines: afterLines },
        `Status ${order.status} → ${status} by admin`,
      );
      await recalcOrder(tx, id);
      await lockCustomer(tx, order.userId);
      await syncPaymentStatus(tx, order.userId);
    });
    if (status === 'DELIVERED' && order.status !== 'DELIVERED') await notifyOrderDelivered(id);

    return Response.json({ message: 'Order status updated' });
  } catch (error) {
    return fail(error, 'Error updating order status');
  }
}

// DELETE – Delete an order and give back the boxes it still holds
export async function DELETE(
  req: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    if (!(await admin())) return Response.json({ error: 'Unauthorized' }, { status: 401 });
    const { id } = await params;

    await prisma.$transaction(async (tx) => {
      const order = await tx.order.findUnique({ where: { id }, include: { items: true } });
      if (!order) throw new InvoiceError('Order not found');
      // Short, missing, returned and cancelled boxes were already given back: only the rest comes back now
      await syncOrderStock(
        tx,
        order,
        { status: order.status, lines: order.items },
        { status: order.status, lines: [] },
        'Order deleted by admin',
      );
      await tx.order.delete({ where: { id } });
      await lockCustomer(tx, order.userId);
      await syncPaymentStatus(tx, order.userId);
    });

    return Response.json({ message: 'Order deleted successfully' });
  } catch (error) {
    return fail(error, 'Internal server error');
  }
}
