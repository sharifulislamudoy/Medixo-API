import { getServerSession } from '../../../lib/context';
import { prisma } from '../../../lib/prisma';
import { Prisma } from '@prisma/client';
import { recalcOrder, toPaisa } from '../../../lib/invoice';
import { applyProcessingOffer, getAppSettings } from '../../../lib/offers';
import { normalizeBdPhone } from '../../../lib/phone';
import { findDuplicateGroups, resolveDuplicates } from '../../../lib/order-checks';
import { EVERY_ORDER, readRun, runWhere, splitByDelivery, type DeliveryRun } from '../../../lib/delivery-slot';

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
    if (Number.isNaN(cutoffDate.getTime())) return Response.json({ error: 'Cutoff time required' }, { status: 400 });

    // Possible duplicate orders first: the admin confirms each shop (see /review) before anything moves
    const review = await findDuplicateGroups(prisma, cutoffDate);
    if (review.length) {
      return Response.json({ error: 'Some shops may have ordered the same thing twice. Check them first.', review }, { status: 409 });
    }

    const result = await prisma.$transaction((tx) => processPendingOrders(tx, cutoffDate), { timeout: 30000 });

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
 * PENDING orders placed up to the cutoff → PROCESSING, merged per shop and delivery (day + slot), offers decided once on the merged total.
 * With a run, only that delivery's orders are processed (Buying); the rest stay PENDING.
 * Used by Orders > Process and by Buying > Start buying / Add new orders (same rules everywhere).
 */
export async function processPendingOrders(tx: Prisma.TransactionClient, cutoffDate: Date, run: DeliveryRun = EVERY_ORDER): Promise<ProcessResult> {
        // 1. Find all PENDING orders placed before cutoff
        const pendingOrders = await tx.order.findMany({
          where: {
            status: 'PENDING',
            orderDate: { lte: cutoffDate },
            ...runWhere(run),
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

        // 4. Merge orders per customer (by phone) and delivery, and collect updated target order IDs
        const { mergedCount, updatedTargetIds, placedAt } = await mergeProcessingOrders(tx, processingOrders);

        // 5. Offers for every order this run touched. Small orders are NOT cancelled here any more:
        //    a later order of the same shop may still join them; dispatch asks about orders below the
        //    minimum delivery amount (Admin > Settings).
        const affectedOrderIds = [...new Set([...updatedTargetIds, ...pendingIds])];
        const ordersToProcess = await tx.order.findMany({
          where: {
            id: { in: affectedOrderIds },
            status: 'PROCESSING', // only those still PROCESSING (some may have been cancelled inside merge)
          },
          include: { items: true },
        });

        for (const order of ordersToProcess) {
          // Offer decided here (Admin > Settings); the amount is always recalculated from the lines
          await applyProcessingOffer(tx, { ...order, placedAt: placedAt.get(order.id) }, settings);
          await recalcOrder(tx, order.id);
        }

        return {
          updatedCount: pendingIds.length,
          mergedCount,
        };
      }

/**
 * Optimised merge: uses a Map for fast item lookups, batches total amount updates,
 * and deletes source orders in bulk. Returns the IDs of target orders that were updated.
 */
export async function mergeProcessingOrders(
  tx: Prisma.TransactionClient,
  orders: any[]
): Promise<{ mergedCount: number; updatedTargetIds: string[]; placedAt: Map<string, Date[]> }> {
  // Group by customerPhone, then by delivery: a morning and an evening order stay two invoices
  const shops = new Map<string, any[]>();
  for (const order of orders) {
    const key = normalizeBdPhone(order.customerPhone) ?? order.customerPhone;
    if (!shops.has(key)) shops.set(key, []);
    shops.get(key)!.push(order);
  }
  const groups = [...shops].flatMap(([phone, list]) => splitByDelivery(list).map((g) => [phone, g] as const));

  let mergedCount = 0;
  const updatedTargetIds: string[] = [];
  // when each merged order was placed (a personal offer counts if ANY of them falls in its window)
  const placedAt = new Map<string, Date[]>();

  for (const [phone, group] of groups) {
    if (group.length <= 1) continue;

    // Skip if any order in the group has paymentStatus = 'PAID'
    if (group.some((o) => o.paymentStatus === 'PAID')) {
      console.log(`Skipping merge for phone ${phone} because at least one order is PAID`);
      continue;
    }

    // The merged invoice is the shop's LATEST order: its invoice number and time stay, the earlier
    // orders are added into it (so the invoice tells when the last order came in).
    const placed = (o: any) => new Date(o.lastOrderedAt ?? o.orderDate).getTime();
    const target = group.reduce((best, current) => {
      if (placed(current) > placed(best)) return current;
      if (placed(current) === placed(best) && current.createdAt > best.createdAt) return current;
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
      // the invoice shows when the LAST of the merged orders was placed
      const lastOrderedAt = new Date(Math.max(...[target, ...sources].map((o) => new Date(o.lastOrderedAt ?? o.orderDate).getTime())));
      await tx.order.update({ where: { id: target.id }, data: { lastOrderedAt, ...deliveryOf([target, ...sources]), ...(offerIds.length ? { personalOfferIds: offerIds } : {}) } });
      // money already paid against a merged order now belongs to the merged invoice
      await tx.payment.updateMany({ where: { orderId: { in: sourceIdsToDelete } }, data: { orderId: target.id } });
      // notes shown to the customer (e.g. a duplicate product taken out) stay visible on the merged invoice
      const notes = [target, ...sources].map((o) => o.statusNote).filter(Boolean);
      if (notes.length) await tx.order.update({ where: { id: target.id }, data: { statusNote: [...new Set(notes)].join('; ') } });
      await tx.order.deleteMany({
        where: { id: { in: sourceIdsToDelete } },
      });
      mergedCount += sourceIdsToDelete.length;
      updatedTargetIds.push(target.id); // target was updated
    }
  }

  return { mergedCount, updatedTargetIds, placedAt };
}

/** What a merged invoice keeps from its parts: the latest delivery day, and when it was first on a buying list */
function deliveryOf(parts: any[]) {
  const listed = parts.map((o) => o.buyingListedAt).filter(Boolean).map((d: Date) => d.getTime());
  return {
    ...(parts[0].deliverySlot ? { deliveryDate: new Date(Math.max(...parts.map((o) => o.deliveryDate.getTime()))) } : {}),
    ...(listed.length ? { buyingListedAt: new Date(Math.min(...listed)) } : {}),
  };
}

/**
 * POST admin/process-orders-by-time/review {cutoff, userId, orderId, action: "KEEP" | "REMOVE_DUPLICATES", slot, day}
 * The admin's answer for one shop shown by the duplicate check. Returns the shops still left to check
 * (of the delivery being bought for, when slot and day are sent).
 */
export async function REVIEW(req: Request) {
  const session = await getServerSession();
  if (!session?.user || session.user.role !== 'ADMIN') return Response.json({ error: 'Unauthorized' }, { status: 401 });
  const { cutoff, userId, orderId, action, slot, day } = await req.json().catch(() => ({}));
  const cutoffDate = new Date(cutoff);
  if (!cutoff || Number.isNaN(cutoffDate.getTime()) || typeof userId !== 'string' || !['KEEP', 'REMOVE_DUPLICATES'].includes(action))
    return Response.json({ error: 'Choose a shop and an answer.' }, { status: 400 });
  const result = await prisma.$transaction((tx) => resolveDuplicates(tx, userId, cutoffDate, action, typeof orderId === 'string' ? orderId : undefined), { timeout: 30000 });
  const review = await findDuplicateGroups(prisma, cutoffDate, readRun({ slot, day }) ?? EVERY_ORDER);
  return Response.json({ ...result, review });
}
