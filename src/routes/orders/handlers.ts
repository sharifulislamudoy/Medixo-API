// app/api/orders/route.ts

import { getServerSession } from '../../lib/context';
import { prisma } from '../../lib/prisma';
import { moveStock, customerLabel } from "../../lib/stock";
import { NO_OFFER, calcInvoicePaisa, cleanMoney, toPaisa, toTaka } from "../../lib/invoice";

export async function POST(req: Request) {
  try {
    const session = await getServerSession();
    if (!session?.user?.id) {
      return Response.json({ error: 'Unauthorized' }, { status: 401 });
    }

    const { items, totalPrice } = await req.json();

    if (!Number.isFinite(totalPrice) || !items || !Array.isArray(items) || items.length === 0 || items.some((i: any) => !i || typeof i.id !== "string" || !Number.isSafeInteger(i.quantity) || i.quantity < 1) || new Set(items.map((i:any)=>i.id)).size !== items.length) {
      return Response.json({ error: 'No items provided' }, { status: 400 });
    }

    // Fetch site settings
    const settings = await prisma.siteSettings.findFirst();
    const cutoffHour = settings?.dailyCutoffHour ?? 11;
    const cutoffMinute = settings?.dailyCutoffMinute ?? 0;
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
    const todayCutoff = new Date(
      now.getFullYear(),
      now.getMonth(),
      now.getDate(),
      cutoffHour,
      cutoffMinute,
      0,
      0
    );

    // Determine if this order is placed after cutoff
    const isAfterCutoff = now > todayCutoff;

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
      ).total,
    );

    if (Math.abs(toPaisa(calculatedTotal) - toPaisa(totalPrice)) > 1) {
      return Response.json({ error: 'Total price mismatch' }, { status: 400 });
    }

    // -------------------------------
    // Invoice number generation
    // -------------------------------
    // -------------------------------
    // Delivery date calculation
    // -------------------------------
    let deliveryDate: Date;
    if (isAfterCutoff) {
      // After cutoff → next day delivery
      deliveryDate = new Date(now);
      deliveryDate.setDate(now.getDate() + 1);
    } else {
      deliveryDate = new Date(now);
    }
    deliveryDate.setHours(23, 59, 59, 999);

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
      const invoiceNo = String(row.next).padStart(4, "0");
      const newOrder = await tx.order.create({
        data: {
          invoiceNo,
          customerName: user.name,
          customerShopName: user.shopName,
          customerAddress: user.address,
          customerPhone: user.phone,
          deliveryDate,
          totalAmount: calculatedTotal,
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

      return newOrder;
    });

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
    console.error('Order creation error:', error);
    return Response.json({ error: error.message || 'Internal server error' }, { status: 500 });
  }
}
