// app/api/orders/route.ts

import { getServerSession } from '../../lib/context';
import { prisma } from '../../lib/prisma';
import { moveStock, customerLabel } from "../../lib/stock";
import { dhakaDayStart } from "../../lib/dhaka-time";
import { refreshOffers } from "../../lib/offers";
import { alertNewOrder } from "../../lib/telegram";
import { normalizeBdPhone } from "../../lib/phone";
import { cutoffPassed, deliveryOptions, readDay, readSlot, slotCutoffs } from "../../lib/delivery-slot";
import { limitResponse, OrderLimitError, orderLimits } from "../../lib/order-limit";
import { NO_OFFER, calcInvoicePaisa, cleanMoney, roundTakaPaisa, toPaisa, toTaka } from "../../lib/invoice";

export async function POST(req: Request) {
  try {
    const session = await getServerSession();
    if (!session?.user?.id) {
      return Response.json({ error: 'Unauthorized' }, { status: 401 });
    }

    const { items, totalPrice, deliveryDay, deliverySlot } = await req.json();

    if (!Number.isFinite(totalPrice) || !items || !Array.isArray(items) || items.length === 0 || items.some((i: any) => !i || typeof i.id !== "string" || !Number.isSafeInteger(i.quantity) || i.quantity < 1) || new Set(items.map((i:any)=>i.id)).size !== items.length) {
      return Response.json({ error: 'No items provided' }, { status: 400 });
    }

    // Fetch site settings
    const settings = await prisma.siteSettings.findFirst();
    const minFirstOrder = settings?.minFirstOrderAmount ?? 0;

    // Check orders‑off period
    const now = new Date();
    if (settings?.orderOffStart && settings?.orderOffEnd) {
      if (now >= settings.orderOffStart && now <= settings.orderOffEnd) {
        return Response.json(
          { error: 'Orders are currently off. Please try again later.' },
          { status: 403 }
        );
      }
    }

    // Compute today's cutoff DateTime
    // (Dhaka time, whatever time zone the server runs in — Vercel runs in UTC)
    const dayStart = dhakaDayStart(now);
    const { cutoff: todayCutoff, passed: isAfterCutoff } = cutoffPassed(now, settings);

    // The day and slot the shop chose. A page opened before slots existed sends neither: the order then
    // gets the old automatic day and no slot (it goes with the next dispatch).
    const slot = readSlot(deliverySlot);
    const day = readDay(deliveryDay);
    if (deliverySlot !== undefined || deliveryDay !== undefined) {
      if (!slot || !day) return Response.json({ error: 'Choose a delivery date and Morning or Evening.' }, { status: 400 });
      if (!deliveryOptions(now, slotCutoffs(settings)).some((o) => o.day === deliveryDay && o.slots.includes(slot)))
        return Response.json({ error: 'That delivery time is no longer available. Please choose another one.', code: 'DELIVERY_SLOT' }, { status: 409 });
    }

    // Fetch user details
    const user = await prisma.user.findUnique({
      where: { id: session.user.id },
      select: {
        name: true,
        shopName: true,
        address: true,
        phone: true,
        deliveryCode: { select: { id: true, code: true } },
        area: {
          include: { deliveryCode: true },
        },
      },
    });

    if (!user) {
      return Response.json({ error: 'User not found' }, { status: 404 });
    }

    // -------------------------------
    // First‑order‑after‑cutoff check
    // -------------------------------
    if (isAfterCutoff && minFirstOrder > 0) {
      const ordersAfterCutoff = await prisma.order.count({
        where: {
          userId: session.user.id,
          orderDate: { gte: todayCutoff },
        },
      });

      if (ordersAfterCutoff === 0 && totalPrice < minFirstOrder) {
        return Response.json(
          {
            error: `The first order placed after the daily cutoff must be at least ৳${minFirstOrder.toFixed(2)}. Please add more items or come back later.`,
          },
          { status: 400 }
        );
      }
    }

    // -------------------------------
    // Validate products & calculate total
    // -------------------------------
    const productIds = items.map((i: any) => i.id);
    const products = await prisma.product.findMany({
      where: { id: { in: productIds } },
    });
    const productMap = new Map(products.map(p => [p.id, p]));

    const orderItemsData = items.map((item: any) => {
      const product = productMap.get(item.id);
      if (!product) throw new Error(`Product ${item.id} not found`);
      if (!product.status || !(product.sellPrice > 0)) {
        throw new Error(`Product ${product.name} is not available`);
      }
      return {
        productId: item.id,
        quantity: item.quantity,
        // Locked for this order: the customer pays this price whatever happens to cost later
        price: cleanMoney(product.sellPrice),
        // Expected cost at the time of the order (used to see real profit after buying)
        costPrice: cleanMoney(product.costPrice),
      };
    });
    // New orders have no offer yet (it is decided when the order is processed)
    const calculatedTotal = toTaka(
      calcInvoicePaisa(
        orderItemsData.map((l: { quantity: number; price: number }) => ({ ...l, shortQuantity: 0, missingQuantity: 0, returnedQuantity: 0, faultReturnQuantity: 0, extraDiscountPercent: 0 })),
        NO_OFFER,
      ).billed,
    );

    // the bag's sum of price × qty (before any discount or rounding)
    if (Math.abs(toPaisa(calculatedTotal) - toPaisa(totalPrice)) > 1) {
      return Response.json({ error: 'Total price mismatch' }, { status: 400 });
    }

    // -------------------------------
    // Invoice number generation
    // -------------------------------
    // -------------------------------
    // Delivery date calculation
    // -------------------------------
    // the chosen day; without one: end of today in Dhaka, or end of tomorrow after the cutoff
    const DAY = 24 * 3600 * 1000;
    const deliveryDate = day ?? new Date(dayStart.getTime() + (isAfterCutoff ? 2 : 1) * DAY - 1);

    // Customer's own delivery code first; the area's code is the old fallback.
    const deliveryCodeId = user.deliveryCode?.id || user.area?.deliveryCode?.id || null;

    // -------------------------------
    // Create order & update stock
    // -------------------------------
    const order = await prisma.$transaction(async (tx) => {
      // Allocate invoice numbers inside the order transaction, including concurrent checkouts.
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(684001)`;
      const [row] = await tx.$queryRaw<Array<{ next: bigint }>>`
        SELECT COALESCE(MAX("invoiceNo"::bigint), 0) + 1 AS next FROM "Order"
        WHERE "invoiceNo" ~ '^[0-9]+$'`;
      // checked after the lock above, so two orders sent at the same moment are both counted
      const limits = await orderLimits(tx, { userId: session.user.id, productIds });
      const over = orderItemsData.filter((l) => l.quantity > limits.get(l.productId)!.allowed).map((l) => limits.get(l.productId)!);
      if (over.length) throw new OrderLimitError(over);
      const invoiceNo = String(row.next).padStart(4, "0");
      const newOrder = await tx.order.create({
        data: {
          invoiceNo,
          customerName: user.name,
          customerShopName: user.shopName,
          customerAddress: user.address,
          customerPhone: normalizeBdPhone(user.phone) ?? user.phone,
          deliveryDate,
          deliverySlot: slot,
          // payable before offers (whole taka); refreshOffers below sets the real total
          totalAmount: toTaka(roundTakaPaisa(toPaisa(calculatedTotal))),
          originalTotal: calculatedTotal,
          userId: session.user.id,
          deliveryCodeId,
          items: {
            create: orderItemsData,
          },
        },
      });

      for (const item of items) {
        await moveStock(tx, {
          productId: item.id,
          change: -item.quantity,
          type: "SELL",
          reference: invoiceNo,
          party: customerLabel(newOrder),
        });
      }

      // offers are decided now (same rule as the checkout preview), so the saved total is what the
      // customer saw: order offer → personal offer on what is left → rounding
      await refreshOffers(tx, newOrder.id);
      return tx.order.findUniqueOrThrow({ where: { id: newOrder.id } });
    }, { timeout: 30000 });

    await alertNewOrder({ orderId: order.id, lines: orderItemsData });

    return Response.json(
      {
        orderId: order.id,
        invoiceNo: order.invoiceNo,
        trCode: user.area?.trCode || null,
        deliveryCode: user.deliveryCode?.code || user.area?.deliveryCode?.code || null,
      },
      { status: 201 }
    );
  } catch (error: any) {
    if (error instanceof OrderLimitError) return limitResponse(error);
    console.error('Order creation error:', error);
    return Response.json({ error: error.message || 'Internal server error' }, { status: 500 });
  }
}
