import { getServerSession } from '../../../lib/context';
import { prisma } from '../../../lib/prisma';
import { Prisma } from '@prisma/client';
import {
  MIN_ORDER_AMOUNT,
  NO_OFFER,
  calcInvoicePaisa,
  recalcOrder,
  syncOrderStock,
  toPaisa,
} from '../../../lib/invoice';
import { applyProcessingOffer, getAppSettings } from '../../../lib/offers';

// Define return type for the transaction
interface ProcessResult {
  updatedCount: number;
  mergedCount: number;
}

export async function POST(req: Request) {
  try {
    const session = await getServerSession();
    if (!session?.user || session.user.role !== 'ADMIN') {
      return Response.json({ error: 'Unauthorized' }, { status: 401 });
    }

    const { cutoff } = await req.json();
    if (!cutoff) {
      return Response.json({ error: 'Cutoff time required' }, { status: 400 });
    }

    const cutoffDate = new Date(cutoff);

    // Increase transaction timeout to 30 seconds
    const result = await prisma.$transaction<ProcessResult>(
      async (tx) => {
        // 1. Find all PENDING orders placed before cutoff
        const pendingOrders = await tx.order.findMany({
          where: {
            status: 'PENDING',
            orderDate: { lte: cutoffDate },
          },
          select: { id: true },
        });

        const pendingIds = pendingOrders.map((o) => o.id);

        const settings = await getAppSettings(tx);

        // 2. Update them to PROCESSING
        if (pendingIds.length > 0) {
          await tx.order.updateMany({
            where: { id: { in: pendingIds } },
            data: { status: 'PROCESSING' },
          });
        }

        // 3. Fetch all PROCESSING orders (including those just updated)
        const processingOrders = await tx.order.findMany({
          where: { status: 'PROCESSING' },
          include: {
            items: {
              include: {
                product: {
                  select: { id: true, name: true },
                },
              },
            },
          },
        });

        // 4. Merge orders per customer (by phone) and collect updated target order IDs
        const { mergedCount, updatedTargetIds, placedAt } = await mergeProcessingOrders(tx, processingOrders);

        // 5. Apply cancellation (≤500) and discount (>4000) to all orders that are now in PROCESSING
        //    and were affected by this run (i.e., their IDs are in updatedTargetIds or were originally pending)
        const affectedOrderIds = [...new Set([...updatedTargetIds, ...pendingIds])];
        const ordersToProcess = await tx.order.findMany({
          where: {
            id: { in: affectedOrderIds },
            status: 'PROCESSING', // only those still PROCESSING (some may have been cancelled inside merge)
          },
          include: { items: true },
        });

        for (const order of ordersToProcess) {
          // Ordered amount (all boxes x locked price), in paisa
          const gross = calcInvoicePaisa(order.items, NO_OFFER).gross;
          if (gross <= toPaisa(MIN_ORDER_AMOUNT)) {
            // Too small: cancel and give its boxes back to stock
            await tx.order.update({ where: { id: order.id }, data: { status: 'CANCELLED' } });
            await syncOrderStock(
              tx,
              order,
              { status: order.status, lines: order.items },
              { status: 'CANCELLED', lines: order.items },
              `Cancelled: order of ৳${MIN_ORDER_AMOUNT} or less`,
            );
          } else {
            // Offer decided here (Admin > Settings); the amount is always recalculated from the lines
            await applyProcessingOffer(tx, { ...order, placedAt: placedAt.get(order.id) }, settings);
          }
          await recalcOrder(tx, order.id);
        }

        return {
          updatedCount: pendingIds.length,
          mergedCount,
        };
      },
      { timeout: 30000 } // 30 seconds
    );

    return Response.json({
      message: 'Orders processed, merged, and rules applied',
      count: result.updatedCount,
      merged: result.mergedCount,
    });
  } catch (error) {
    console.error(error);
    return Response.json({ error: 'Internal error' }, { status: 500 });
  }
}

/**
 * Optimised merge: uses a Map for fast item lookups, batches total amount updates,
 * and deletes source orders in bulk. Returns the IDs of target orders that were updated.
 */
async function mergeProcessingOrders(
  tx: Prisma.TransactionClient,
  orders: any[]
): Promise<{ mergedCount: number; updatedTargetIds: string[]; placedAt: Map<string, Date[]> }> {
  // Group by customerPhone
  const groups = new Map<string, any[]>();
  for (const order of orders) {
    const key = order.customerPhone;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key)!.push(order);
  }

  let mergedCount = 0;
  const updatedTargetIds: string[] = [];
  // when each merged order was placed (a personal offer counts if ANY of them falls in its window)
  const placedAt = new Map<string, Date[]>();

  for (const [phone, group] of groups.entries()) {
    if (group.length <= 1) continue;

    // Skip if any order in the group has paymentStatus = 'PAID'
    if (group.some((o) => o.paymentStatus === 'PAID')) {
      console.log(`Skipping merge for phone ${phone} because at least one order is PAID`);
      continue;
    }

    // Choose target order: highest totalAmount (tie → earliest createdAt)
    const target = group.reduce((best, current) => {
      if (current.totalAmount > best.totalAmount) return current;
      if (current.totalAmount === best.totalAmount && current.createdAt < best.createdAt)
        return current;
      return best;
    });

    const sources = group.filter((o) => o.id !== target.id);
    const sourceIdsToDelete: string[] = [];

    // Build a quick‑lookup map for target items: key = `${productId}:${price}`
    const targetItemMap = new Map<string, any>();
    for (const item of target.items) {
      const key = `${item.productId}:${item.price}`;
      targetItemMap.set(key, item);
    }

    for (const source of sources) {

      for (const sourceItem of source.items) {
        const key = `${sourceItem.productId}:${sourceItem.price}`;
        const existingItem = targetItemMap.get(key);

        if (existingItem) {
          // Update existing item: every count moves over, so stock and the invoice stay exact
          const merged = {
            quantity: existingItem.quantity + sourceItem.quantity,
            shortQuantity: existingItem.shortQuantity + sourceItem.shortQuantity,
            missingQuantity: existingItem.missingQuantity + sourceItem.missingQuantity,
            returnedQuantity: existingItem.returnedQuantity + sourceItem.returnedQuantity,
            faultReturnQuantity: existingItem.faultReturnQuantity + sourceItem.faultReturnQuantity,
            // Expected cost: weighted by quantity
            costPrice:
              existingItem.costPrice == null || sourceItem.costPrice == null
                ? existingItem.costPrice ?? sourceItem.costPrice
                : Math.round(
                    (toPaisa(existingItem.costPrice) * existingItem.quantity +
                      toPaisa(sourceItem.costPrice) * sourceItem.quantity) /
                      (existingItem.quantity + sourceItem.quantity),
                  ) / 100,
          };
          await tx.orderItem.update({
            where: { id: existingItem.id },
            data: merged,
          });
          // Update the map and in‑memory item for subsequent sources
          Object.assign(existingItem, merged);
        } else {
          // Create new item in target order
          const newItem = await tx.orderItem.create({
            data: {
              orderId: target.id,
              productId: sourceItem.productId,
              quantity: sourceItem.quantity,
              price: sourceItem.price,
              costPrice: sourceItem.costPrice,
              shortQuantity: sourceItem.shortQuantity,
              missingQuantity: sourceItem.missingQuantity,
              returnedQuantity: sourceItem.returnedQuantity,
              faultReturnQuantity: sourceItem.faultReturnQuantity,
            },
          });
          // Add to map and to target.items array
          target.items.push(newItem);
          targetItemMap.set(key, newItem);
        }

      }
      // Totals are recalculated from the lines after merging (see the processing loop)

      // Mark source for deletion
      sourceIdsToDelete.push(source.id);
    }

    // Delete all source orders in one query
    if (sourceIdsToDelete.length > 0) {
      placedAt.set(target.id, [target.orderDate, ...sources.map((o) => o.orderDate)]);
      // personal offers the merged orders already used stay with the target
      const offerIds = [...new Set([target, ...sources].flatMap((o) => o.personalOfferIds ?? []))];
      if (offerIds.length) await tx.order.update({ where: { id: target.id }, data: { personalOfferIds: offerIds } });
      await tx.order.deleteMany({
        where: { id: { in: sourceIdsToDelete } },
      });
      mergedCount += sourceIdsToDelete.length;
      updatedTargetIds.push(target.id); // target was updated
    }
  }

  return { mergedCount, updatedTargetIds, placedAt };
}
