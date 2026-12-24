// src/delivery/rider.controller.ts
// Delivery app (one screen per job). Every money / stock change goes through src/lib/delivery-order.ts
// and src/lib/payments.ts, the same code the admin side uses.
//
// One "complete" action covers every case at the door:
//   paid in full · part returned · all returned · kept but nothing paid (due) · part paid · left out in packing
// and any mix of them. At the door the delivery man takes money for that order only: full, part or nothing
// (due). Old dues are received by the office (bank, or cash a delivery man brings) and recorded by the admin.
import {
  BadRequestException,
  Body,
  ConflictException,
  Controller,
  ForbiddenException,
  Get,
  HttpException,
  NotFoundException,
  Param,
  Post,
  Query,
  Req,
} from "@nestjs/common";
import type { Request } from "express";
import { prisma } from "../lib/prisma";
import { authenticate } from "../transport";
import { currentUser } from "../lib/context";
import { HttpError, applyChanges, loadDeliveryOrder, saveDeliveryChange, type LineChange } from "../lib/delivery-order";
import { InvoiceError, calcInvoice, keptQty, termsOf, toPaisa, toTaka } from "../lib/invoice";
import { PaymentError, customerAccount, dueByCustomer, paidPerOrder } from "../lib/payments";
import { dhakaDayKey, dhakaDayStart, dhakaMonthRange, dhakaMonthKey } from "../lib/dhaka-time";

async function rider(req: Request) {
  const user = await authenticate(req);
  if (user.role !== "DELIVERY_BOY") throw new ForbiddenException();
  const me = await prisma.user.findUnique({
    where: { id: user.id },
    select: { id: true, name: true, email: true, deliveryCodeId: true, deliveryCode: { select: { code: true } } },
  });
  if (!me) throw new ForbiddenException();
  return me;
}

/** Runs shared code that reads the signed-in user (getServerSession) */
function asRider<T>(me: Awaited<ReturnType<typeof rider>>, fn: () => Promise<T>) {
  return currentUser.run({ id: me.id, name: me.name, email: me.email, role: "DELIVERY_BOY", deliveryCodeId: me.deliveryCodeId }, fn);
}

function nest(e: unknown): never {
  if (e instanceof HttpException) throw e;
  if (e instanceof HttpError) {
    if (e.status === 404) throw new NotFoundException(e.message);
    if (e.status === 403) throw new ForbiddenException(e.message);
    throw new BadRequestException(e.message);
  }
  if (e instanceof InvoiceError || e instanceof PaymentError) throw new BadRequestException(e.message);
  if ((e as { code?: string }).code === "P2025") throw new ConflictException("Order changed. Refresh to continue.");
  throw e;
}

/** Customers this delivery man serves: whoever got their latest delivery from his delivery code */
async function myCustomers(codeId: string) {
  const latest = await prisma.order.findMany({
    where: { status: "DELIVERED" },
    orderBy: [{ orderDate: "desc" }],
    distinct: ["userId"],
    select: { userId: true, deliveryCodeId: true },
  });
  return latest.filter((o) => o.deliveryCodeId === codeId).map((o) => o.userId);
}

type CompleteBody = {
  items?: { productId: string; missingQuantity?: number; returnedQuantity?: number; faultReturnQuantity?: number }[];
  collected?: number;
  preview?: boolean;
};

@Controller()
export class RiderController {
  /** Today's deliveries, with each shop's old due */
  @Get("rider/orders")
  async orders(@Req() req: Request) {
    const me = await rider(req);
    if (!me.deliveryCodeId) return { code: null, name: me.name, orders: [], toCollect: 0 };
    const orders = await prisma.order.findMany({
      where: { deliveryCodeId: me.deliveryCodeId, status: "SHIPPED" },
      orderBy: [{ customerShopName: "asc" }, { orderDate: "asc" }],
      select: {
        id: true, invoiceNo: true, orderDate: true, userId: true, customerName: true, customerShopName: true,
        customerPhone: true, customerAddress: true, totalAmount: true, _count: { select: { items: true } },
        // the shop's pin, for the map, the distance and the Directions button
        user: { select: { shopLat: true, shopLng: true, shopLocationAccuracy: true } },
      },
    });
    const dues = await dueByCustomer(prisma, [...new Set(orders.map((o) => o.userId))]);
    let toCollect = 0;
    const out = orders.map((o) => {
      const previousDue = Math.max(0, dues.get(o.userId) ?? 0);
      toCollect += toPaisa(o.totalAmount);
      const { user, _count, ...rest } = o;
      const pin = user.shopLat != null && user.shopLng != null ? { lat: user.shopLat, lng: user.shopLng, accuracy: user.shopLocationAccuracy } : null;
      return { ...rest, _count, items: _count.items, previousDue, location: pin };
    });
    // toCollect = today's orders only (old dues are the office's)
    return { code: me.deliveryCode?.code ?? null, name: me.name, orders: out, toCollect: toTaka(toCollect) };
  }

  /** One order for the delivery screen */
  @Get("rider/orders/:id")
  async order(@Req() req: Request, @Param("id") id: string) {
    const me = await rider(req);
    const order = await prisma.order.findUnique({
      where: { id },
      include: { items: { include: { product: { select: { name: true, image: true } } }, orderBy: { id: "asc" } } },
    });
    if (!order || !me.deliveryCodeId || order.deliveryCodeId !== me.deliveryCodeId) throw new NotFoundException("Order not found or not yours.");
    const account = await customerAccount(prisma, order.userId, { excludeOrderId: order.id });
    const payments = await prisma.payment.aggregate({ where: { orderId: order.id }, _sum: { amount: true } });
    const shop = await prisma.user.findUnique({ where: { id: order.userId }, select: { shopLat: true, shopLng: true, shopLocationAccuracy: true } });
    const pending = await prisma.locationRequest.findFirst({ where: { userId: order.userId, riderId: me.id, status: "PENDING" }, select: { createdAt: true } });
    return {
      order,
      // the shop's pin (null = none yet) and whether this delivery man already suggested one
      shopLocation: shop?.shopLat != null && shop?.shopLng != null ? { lat: shop.shopLat, lng: shop.shopLng, accuracy: shop.shopLocationAccuracy } : null,
      locationSuggestedAt: pending?.createdAt ?? null,
      invoice: calcInvoice(order.items, termsOf(order)),
      previousDue: Math.max(0, account.due),
      advance: Math.max(0, -account.due),
      collectedOnThisOrder: payments._sum.amount ?? 0,
    };
  }

  /**
   * Finish a delivery. items: what changed at the door (added to what is already recorded):
   *   missingQuantity      left out while packing (our mistake: no charge, the offer stays)
   *   returnedQuantity     customer gave it back (customer's choice)
   *   faultReturnQuantity  given back because of our mistake (wrong / damaged / near expiry)
   * collected: cash taken now (this order and / or old due). preview: work it out, save nothing.
   * Nothing kept at all = the whole order came back (RETURNED).
   */
  @Post("rider/orders/:id/complete")
  async complete(@Req() req: Request, @Param("id") id: string, @Body() b: CompleteBody) {
    const me = await rider(req);
    return asRider(me, async () => {
      try {
        const loaded = await loadDeliveryOrder(id);
        const changes: LineChange[] = (Array.isArray(b?.items) ? b.items : [])
          .filter((i) => (i?.missingQuantity ?? 0) || (i?.returnedQuantity ?? 0) || (i?.faultReturnQuantity ?? 0))
          .map((i) => ({
            productId: i.productId,
            missingQuantity: i.missingQuantity ?? 0,
            returnedQuantity: i.returnedQuantity ?? 0,
            faultReturnQuantity: i.faultReturnQuantity ?? 0,
          }));
        const after = applyChanges(loaded.order, changes);
        const allBack = after.every((l) => keptQty(l) === 0);
        const status = allBack ? ("RETURNED" as const) : ("DELIVERED" as const);
        const invoice = calcInvoice(after, termsOf(loaded.order));
        const account = await customerAccount(prisma, loaded.order.userId, { excludeOrderId: loaded.order.id });
        const already = await prisma.payment.aggregate({ where: { orderId: loaded.order.id }, _sum: { amount: true } });
        const previousDue = account.due; // may be negative (advance)
        const thisOrder = status === "DELIVERED" ? invoice.total : 0;
        // what this shop owes for THIS order: its amount, less money already given for it, less any advance
        const orderDue = toTaka(Math.max(0, toPaisa(thisOrder) - toPaisa(already._sum.amount ?? 0) - Math.max(0, -toPaisa(previousDue))));
        const totalDue = toTaka(Math.max(0, toPaisa(previousDue) + toPaisa(thisOrder) - toPaisa(already._sum.amount ?? 0)));
        const collected = Number(b?.collected ?? 0);
        if (!Number.isFinite(collected) || collected < 0) throw new BadRequestException("Collected must be 0 or more.");
        // At the door the delivery man may take this order's money AND the shop's old due (not more than the shop owes).
        if (toPaisa(collected) > toPaisa(totalDue))
          throw new BadRequestException(`The shop owes ৳${totalDue.toFixed(2)} in all (this order + old due). You cannot take more.`);
        // this order is paid first, the rest clears the oldest due (same rule as everywhere: lib/payments.ts)
        const forOrder = toTaka(Math.min(toPaisa(collected), toPaisa(orderDue)));
        const forOldDue = toTaka(toPaisa(collected) - toPaisa(forOrder));
        const dueAfter = toTaka(toPaisa(totalDue) - toPaisa(collected));
        const orderDueAfter = toTaka(toPaisa(orderDue) - toPaisa(forOrder));
        const previousDueAfter = toTaka(Math.max(0, toPaisa(previousDue) - toPaisa(forOldDue)));
        const summary = {
          status, before: calcInvoice(loaded.order.items, termsOf(loaded.order)), invoice,
          previousDue: toTaka(Math.max(0, toPaisa(previousDue))), orderDue, totalDue, collected,
          forOrder, forOldDue, orderDueAfter, previousDueAfter, dueAfter,
        };
        if (b?.preview) return summary;
        const note = [
          changes.some((c) => c.missingQuantity) && "missing",
          changes.some((c) => c.returnedQuantity) && "customer return",
          changes.some((c) => c.faultReturnQuantity) && "return (our fault)",
        ].filter(Boolean);
        await saveDeliveryChange(
          loaded,
          after,
          {
            status,
            collect: collected,
            paymentNote:
              forOldDue > 0
                ? `Collected at delivery: ৳${forOrder.toFixed(2)} for #${loaded.order.invoiceNo} + ৳${forOldDue.toFixed(2)} old due`
                : undefined,
          },
          allBack ? "Whole order returned" : note.length ? `Delivered (${note.join(", ")})` : "Delivered",
        );
        return summary;
      } catch (e) {
        nest(e);
      }
    });
  }

  /** Shops on my route that still owe money (old dues can also be taken at the next delivery) */
  @Get("rider/dues")
  async dues(@Req() req: Request) {
    const me = await rider(req);
    if (!me.deliveryCodeId) return { total: 0, customers: [] };
    const ids = await myCustomers(me.deliveryCodeId);
    const dues = await dueByCustomer(prisma, ids);
    const users = await prisma.user.findMany({
      where: { id: { in: [...dues.keys()] } },
      select: { id: true, name: true, shopName: true, phone: true, address: true },
    });
    const customers = users
      .map((u) => ({ ...u, due: dues.get(u.id)! }))
      .filter((u) => u.due > 0)
      .sort((a, b) => b.due - a.due);
    return { total: toTaka(customers.reduce((s, c) => s + toPaisa(c.due), 0)), customers };
  }

  /** Today: what I delivered, what came back, cash in my hand */
  @Get("rider/today")
  async today(@Req() req: Request) {
    const me = await rider(req);
    const start = dhakaDayStart();
    const [payments, delivered] = await Promise.all([
      prisma.payment.findMany({
        // cash I took at the door today (money an admin wrote down for me is already at the office)
        where: { collectedById: me.id, recordedById: null, method: "CASH", createdAt: { gte: start } },
        orderBy: { createdAt: "desc" },
        select: { id: true, amount: true, createdAt: true, note: true, order: { select: { invoiceNo: true } }, user: { select: { name: true, shopName: true } } },
      }),
      me.deliveryCodeId
        ? prisma.order.findMany({
            where: {
              deliveryCodeId: me.deliveryCodeId,
              OR: [
                { status: "DELIVERED", deliveredAt: { gte: start } },
                { status: "RETURNED", updatedAt: { gte: start } },
              ],
            },
            select: { id: true, userId: true, invoiceNo: true, customerShopName: true, customerName: true, status: true, totalAmount: true, items: { select: { price: true, returnedQuantity: true, faultReturnQuantity: true, missingQuantity: true, product: { select: { name: true } } } } },
          })
        : [],
    ]);
    const cash = payments.reduce((s, p) => s + toPaisa(p.amount), 0);
    const deliveredTotal = delivered.filter((o) => o.status === "DELIVERED").reduce((s, o) => s + toPaisa(o.totalAmount), 0);
    // boxes I must hand back at the office
    const back = new Map<string, { name: string; qty: number; value: number }>();
    for (const o of delivered)
      for (const l of o.items) {
        const q = l.returnedQuantity + l.faultReturnQuantity;
        if (!q) continue;
        const e = back.get(l.product.name) ?? { name: l.product.name, qty: 0, value: 0 };
        e.qty += q;
        e.value += toPaisa(l.price) * q;
        back.set(l.product.name, e);
      }
    // today's deliveries the shop did not fully pay: the office receives the rest
    const dueOrders: { id: string; invoiceNo: string; shop: string; total: number; paid: number; due: number }[] = [];
    for (const userId of new Set(delivered.filter((o) => o.status === "DELIVERED").map((o) => o.userId))) {
      const paid = await paidPerOrder(prisma, userId);
      for (const o of delivered)
        if (o.userId === userId && o.status === "DELIVERED") {
          const p = paid.get(o.id) ?? 0;
          if (toPaisa(o.totalAmount) - toPaisa(p) > 0)
            dueOrders.push({ id: o.id, invoiceNo: o.invoiceNo, shop: o.customerShopName || o.customerName || "", total: o.totalAmount, paid: p, due: toTaka(toPaisa(o.totalAmount) - toPaisa(p)) });
        }
    }
    return {
      date: dhakaDayKey(new Date()),
      cash: toTaka(cash),
      dueOrders,
      dueToday: toTaka(dueOrders.reduce((s, o) => s + toPaisa(o.due), 0)),
      deliveredOrders: delivered.filter((o) => o.status === "DELIVERED").length,
      returnedOrders: delivered.filter((o) => o.status === "RETURNED").length,
      deliveredTotal: toTaka(deliveredTotal),
      payments,
      returnedItems: [...back.values()].map((r) => ({ ...r, value: toTaka(r.value) })).sort((a, b) => b.value - a.value),
    };
  }

  /** My finished deliveries in a month */
  @Get("rider/history")
  async history(@Req() req: Request, @Query("month") month?: string) {
    const me = await rider(req);
    if (!me.deliveryCodeId) return { month: dhakaMonthKey(new Date()), orders: [] };
    let range;
    try {
      range = dhakaMonthRange(month || new Date());
    } catch {
      throw new BadRequestException("Month must look like 2026-12.");
    }
    const orders = await prisma.order.findMany({
      where: { deliveryCodeId: me.deliveryCodeId, status: { in: ["DELIVERED", "RETURNED"] }, orderDate: { gte: range.start, lt: range.end } },
      orderBy: { orderDate: "desc" },
      select: {
        id: true, invoiceNo: true, orderDate: true, status: true, paymentStatus: true, totalAmount: true,
        customerName: true, customerShopName: true, payments: { select: { amount: true } },
      },
    });
    return {
      month: range.key,
      orders: orders.map(({ payments, ...o }) => ({ ...o, collectedHere: toTaka(payments.reduce((s, p) => s + toPaisa(p.amount), 0)) })),
    };
  }
}
