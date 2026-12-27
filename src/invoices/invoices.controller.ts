// src/invoices/invoices.controller.ts — printed invoices (A5)
//   Admin:    POST admin/invoices/print  {orderIds}   everything the print page needs, one invoice per order
//   Customer: GET  me/orders/by-invoice/:invoiceNo   the page the invoice barcode opens (own orders only)
//
// Each line, like a distributor's invoice:
//   MRP × Qty = Total Value;  Net Pay = what the shop pays for the line (our price, less a personal product offer);
//   Total Disc = Total Value − Net Pay.
// Then: Sub total (Σ Net Pay) − order / monthly offer = Net Payable (= the order's total, to the paisa, so it
// always agrees with the due). Previous due = what the shop owed before this order.
import { BadRequestException, Body, Controller, ForbiddenException, Get, NotFoundException, Param, Post, Req } from "@nestjs/common";
import type { Request } from "express";
import { prisma } from "../lib/prisma";
import { authenticate } from "../transport";
import { calcInvoice, keptQty, termsOf, toPaisa, toTaka } from "../lib/invoice";
import { customerAccount, paidPerOrder } from "../lib/payments";
import { getAppSettings } from "../lib/offers";
import { marketersOf, type MarketerContact } from "../lib/marketers";

const orderSelect = {
  id: true,
  invoiceNo: true,
  orderDate: true,
  deliveryDate: true,
  lastOrderedAt: true,
  shippedAt: true,
  paymentStatus: true,
  status: true,
  userId: true,
  totalAmount: true,
  offerPercent: true,
  offerMinAmount: true,
  bonusPercent: true,
  personalPercent: true,
  personalMinAmount: true,
  customerName: true,
  customerShopName: true,
  customerPhone: true,
  customerAddress: true,
  deliveryCodeId: true,
  deliveryCode: { select: { code: true } },
  // given to another delivery man than the route's own
  assignedRider: { select: { rider: { select: { name: true, phone: true } } } },
  user: { select: { id: true, area: { select: { name: true } } } },
  items: {
    select: {
      productId: true,
      price: true,
      quantity: true,
      shortQuantity: true,
      missingQuantity: true,
      returnedQuantity: true,
      faultReturnQuantity: true,
      extraDiscountPercent: true,
      product: { select: { name: true, mrp: true, generic: { select: { name: true } } } },
    },
  },
} as const;

type OrderRow = NonNullable<Awaited<ReturnType<typeof loadOrder>>>;
const loadOrder = (where: { id: string } | { invoiceNo: string }) => prisma.order.findFirst({ where, select: orderSelect });

async function buildInvoice(o: OrderRow, riders: Map<string, { name: string; phone: string }>, marketers: Map<string, MarketerContact>) {
  const inv = calcInvoice(o.items, termsOf(o));
  const lines = o.items
    .map((l) => {
      const qty = keptQty(l);
      const mrp = Math.max(l.product.mrp, l.price); // MRP is never below what we charge
      const value = toPaisa(mrp) * qty;
      const gross = toPaisa(l.price) * qty;
      const extra = l.extraDiscountPercent > 0 ? Math.round((gross * l.extraDiscountPercent) / 100) : 0;
      const net = gross - extra;
      return { name: l.product.name, generic: l.product.generic?.name ?? null, mrp, qty, value: toTaka(value), discount: toTaka(value - net), net: toTaka(net) };
    })
    .filter((l) => l.qty > 0)
    .sort((a, b) => a.name.localeCompare(b.name));
  const sum = (k: "value" | "discount" | "net") => toTaka(lines.reduce((s, l) => s + toPaisa(l[k]), 0));
  // order offer + personal order offer (taken after it, on what is left) + monthly offer
  const special = toTaka(toPaisa(inv.offerDiscount) + toPaisa(inv.personalDiscount) + toPaisa(inv.bonusDiscount));
  // Previous due = what the shop owes apart from this order. For a delivered order, take what is still
  // unpaid on it away from the whole balance (its payments are in the balance too).
  let previousDue: number;
  if (o.status === "DELIVERED") {
    const [all, paid] = await Promise.all([customerAccount(prisma, o.userId), paidPerOrder(prisma, o.userId)]);
    const unpaidHere = Math.max(0, toPaisa(inv.total) - toPaisa(paid.get(o.id) ?? 0));
    previousDue = toTaka(toPaisa(all.due) - unpaidHere);
  } else {
    previousDue = (await customerAccount(prisma, o.userId)).due;
  }
  const rider = o.assignedRider?.rider ?? (o.deliveryCodeId ? riders.get(o.deliveryCodeId) ?? null : null);
  return {
    id: o.id,
    invoiceNo: o.invoiceNo,
    orderDate: o.orderDate,
    // merged orders: the time the last one was placed
    orderedAt: o.lastOrderedAt ?? o.orderDate,
    // the day we dispatched it (empty until it is shipped)
    dispatchedAt: o.shippedAt,
    status: o.status,
    paymentStatus: o.paymentStatus,
    customer: {
      id: o.user.id,
      shop: o.customerShopName,
      name: o.customerName,
      phone: o.customerPhone,
      address: o.customerAddress,
      area: o.user.area?.name ?? null,
      route: o.deliveryCode?.code ?? null,
    },
    deliveryMan: rider,
    // who brought this shop in
    marketer: marketers.get(o.userId) ?? null,
    lines,
    totals: {
      qty: lines.reduce((s, l) => s + l.qty, 0),
      value: sum("value"),
      discount: sum("discount"),
      subTotal: sum("net"),
      offerPercent: inv.offerDiscount > 0 ? o.offerPercent : 0,
      offerDiscount: inv.offerDiscount,
      // personal order offer: personalPercent % of personalOn (= sale − order offer)
      personalPercent: inv.personalDiscount > 0 ? o.personalPercent : 0,
      personalDiscount: inv.personalDiscount,
      personalOn: inv.afterOffer,
      bonusPercent: inv.bonusDiscount > 0 ? o.bonusPercent : 0,
      bonusDiscount: inv.bonusDiscount,
      special,
      // whole taka: .50 and up goes up, below .50 goes down
      beforeRound: inv.beforeRound,
      round: inv.round,
      payable: inv.total,
    },
    // positive = owed before this order; negative = paid in advance
    previousDue,
  };
}

async function ridersByRoute() {
  const r = await prisma.user.findMany({ where: { role: "DELIVERY_BOY", deliveryCodeId: { not: null } }, select: { name: true, phone: true, deliveryCodeId: true } });
  return new Map(r.map((x) => [x.deliveryCodeId!, { name: x.name, phone: x.phone }]));
}

@Controller()
export class InvoicesController {
  @Post("admin/invoices/print")
  async print(@Req() req: Request, @Body() b: { orderIds?: unknown }) {
    const u = await authenticate(req);
    if (u.role !== "ADMIN") throw new ForbiddenException();
    const ids = Array.isArray(b?.orderIds) ? [...new Set(b.orderIds.filter((x): x is string => typeof x === "string"))] : [];
    if (!ids.length) throw new BadRequestException("Choose at least one order.");
    if (ids.length > 300) throw new BadRequestException("At most 300 invoices at a time.");
    const [settings, riders, orders] = await Promise.all([
      getAppSettings(prisma),
      ridersByRoute(),
      prisma.order.findMany({ where: { id: { in: ids } }, select: orderSelect }),
    ]);
    const marketers = await marketersOf(orders.map((o) => o.userId));
    // keep the order the admin selected them in
    const byId = new Map(orders.map((o) => [o.id, o]));
    const invoices = [];
    for (const id of ids) {
      const o = byId.get(id);
      if (o) invoices.push(await buildInvoice(o, riders, marketers));
    }
    return {
      company: {
        name: settings.invoiceCompany,
        address: settings.invoiceAddress,
        phone: settings.invoicePhone,
        email: settings.invoiceEmail,
        website: settings.invoiceWebsite,
      },
      customerSiteUrl: settings.customerSiteUrl,
      printedAt: new Date(),
      invoices,
    };
  }

  @Get("me/orders/by-invoice/:invoiceNo")
  async mine(@Req() req: Request, @Param("invoiceNo") invoiceNo: string) {
    const u = await authenticate(req);
    if (u.role !== "SHOP_OWNER") throw new ForbiddenException();
    const o = await loadOrder({ invoiceNo });
    // someone else's invoice looks exactly like a missing one
    if (!o || o.userId !== u.id) throw new NotFoundException("Order not found.");
    return buildInvoice(o, await ridersByRoute(), await marketersOf([o.userId]));
  }
}
