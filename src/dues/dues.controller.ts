// src/dues/dues.controller.ts
// Admin > Dues: who owes how much, and today's deliveries that were not fully paid.
//   GET admin/dues?q=&code=      summary, shops with due, today's unpaid deliveries, delivery men (for "brought by")
//   GET admin/dues/:userId       one shop's unpaid orders (paid / left on each)
//   GET me/dues                  customer: my unpaid orders
// Money is received with POST admin/customers/:id/payments (see lib/receive-payment.ts).
import { Controller, ForbiddenException, Get, NotFoundException, Param, Query, Req } from "@nestjs/common";
import { phoneSearch } from "../lib/phone";
import type { Request } from "express";
import { prisma } from "../lib/prisma";
import { authenticate } from "../transport";
import { toPaisa, toTaka } from "../lib/invoice";
import { customerAccount, dueByCustomer, paidPerOrder } from "../lib/payments";
import { dhakaDayStart } from "../lib/dhaka-time";
import { customerLedger } from "../lib/ledger";

async function admin(req: Request) {
  const u = await authenticate(req);
  if (u.role !== "ADMIN") throw new ForbiddenException();
  return u;
}

type Unpaid = { id: string; invoiceNo: string; orderDate: Date; deliveredAt: Date | null; total: number; paid: number; due: number };

/** Delivered orders of one shop that still have money left, oldest first */
async function unpaidOrders(userId: string): Promise<Unpaid[]> {
  const [orders, paid] = await Promise.all([
    prisma.order.findMany({
      where: { userId, status: "DELIVERED" },
      orderBy: [{ orderDate: "asc" }, { createdAt: "asc" }, { id: "asc" }],
      select: { id: true, invoiceNo: true, orderDate: true, deliveredAt: true, totalAmount: true },
    }),
    paidPerOrder(prisma, userId),
  ]);
  return orders
    .map((o) => {
      const p = paid.get(o.id) ?? 0;
      return { id: o.id, invoiceNo: o.invoiceNo, orderDate: o.orderDate, deliveredAt: o.deliveredAt, total: o.totalAmount, paid: p, due: toTaka(toPaisa(o.totalAmount) - toPaisa(p)) };
    })
    .filter((o) => o.due > 0);
}

@Controller()
export class DuesController {
  /** Customer: what I still owe, order by order */
  @Get("me/dues")
  async mine(@Req() req: Request) {
    const u = await authenticate(req);
    if (u.role !== "SHOP_OWNER") throw new ForbiddenException();
    const [account, orders] = await Promise.all([customerAccount(prisma, u.id), unpaidOrders(u.id)]);
    return { due: Math.max(0, account.due), advance: Math.max(0, -account.due), orders };
  }

  /** Customer: my full money statement (every invoice and payment, running balance) */
  @Get("me/dues/ledger")
  async myLedger(@Req() req: Request) {
    const u = await authenticate(req);
    if (u.role !== "SHOP_OWNER") throw new ForbiddenException();
    return customerLedger(prisma, u.id);
  }

  /** Admin: one shop's full money statement */
  @Get("admin/dues/:userId/ledger")
  async ledger(@Req() req: Request, @Param("userId") userId: string) {
    await admin(req);
    const u = await prisma.user.findUnique({ where: { id: userId }, select: { role: true } });
    if (!u || u.role !== "SHOP_OWNER") throw new NotFoundException("Customer not found.");
    return customerLedger(prisma, userId);
  }

  @Get("admin/dues")
  async list(@Req() req: Request, @Query("q") qIn?: string, @Query("code") code?: string) {
    await admin(req);
    const q = (qIn ?? "").trim().toLowerCase();
    const qPhone = q ? phoneSearch(q) : null;
    const dues = await dueByCustomer(prisma);
    const owing = [...dues].filter(([, d]) => d > 0).map(([id]) => id);

    // each shop's route = the route of its latest order
    const [users, latest, riders, codes] = await Promise.all([
      prisma.user.findMany({ where: { id: { in: owing } }, select: { id: true, name: true, shopName: true, phone: true } }),
      prisma.order.findMany({
        where: { userId: { in: owing } },
        orderBy: [{ orderDate: "desc" }],
        distinct: ["userId"],
        select: { userId: true, deliveryCode: { select: { code: true } } },
      }),
      prisma.user.findMany({
        where: { role: "DELIVERY_BOY" },
        orderBy: { name: "asc" },
        select: { id: true, name: true, deliveryCode: { select: { code: true } } },
      }),
      prisma.deliveryCode.findMany({ orderBy: { code: "asc" }, select: { code: true } }),
    ]);
    const routeOf = new Map(latest.map((l) => [l.userId, l.deliveryCode?.code ?? null]));
    const riderOf = new Map(riders.filter((r) => r.deliveryCode).map((r) => [r.deliveryCode!.code, r.name]));

    const customers = [];
    for (const u of users) {
      const route = routeOf.get(u.id) ?? null;
      if (code && route !== code) continue;
      if (q && ![u.shopName, u.name, u.phone].some((x) => x?.toLowerCase().includes(q)) && !(qPhone && u.phone.includes(qPhone))) continue;
      const unpaid = await unpaidOrders(u.id);
      customers.push({
        id: u.id,
        shopName: u.shopName,
        name: u.name,
        phone: u.phone,
        route,
        rider: route ? riderOf.get(route) ?? null : null,
        due: dues.get(u.id)!,
        unpaidOrders: unpaid.length,
        oldestDue: unpaid[0] ? unpaid[0].deliveredAt ?? unpaid[0].orderDate : null,
      });
    }
    customers.sort((a, b) => b.due - a.due);

    // today's deliveries with money left
    const start = dhakaDayStart();
    const todays = await prisma.order.findMany({
      where: { status: "DELIVERED", deliveredAt: { gte: start }, ...(code ? { deliveryCode: { code } } : {}) },
      orderBy: { deliveredAt: "desc" },
      select: {
        id: true, invoiceNo: true, userId: true, totalAmount: true, deliveredAt: true, customerShopName: true, customerName: true, customerPhone: true,
        deliveryCode: { select: { code: true } },
        assignedRider: { select: { rider: { select: { name: true } } } },
        payments: { where: { recordedById: null }, select: { amount: true } },
      },
    });
    const paidCache = new Map<string, Map<string, number>>();
    const today = [];
    for (const o of todays) {
      if (!paidCache.has(o.userId)) paidCache.set(o.userId, await paidPerOrder(prisma, o.userId));
      const paid = paidCache.get(o.userId)!.get(o.id) ?? 0;
      const due = toTaka(toPaisa(o.totalAmount) - toPaisa(paid));
      if (due <= 0) continue;
      const shop = o.customerShopName || o.customerName;
      if (q && ![shop, o.customerPhone, o.invoiceNo].some((x) => x?.toLowerCase().includes(q))) continue;
      today.push({
        orderId: o.id,
        invoiceNo: o.invoiceNo,
        userId: o.userId,
        shop,
        phone: o.customerPhone,
        route: o.deliveryCode?.code ?? null,
        rider: o.assignedRider?.rider.name ?? (o.deliveryCode ? riderOf.get(o.deliveryCode.code) ?? null : null),
        total: o.totalAmount,
        atDoor: toTaka(o.payments.reduce((s, p) => s + toPaisa(p.amount), 0)),
        paid,
        due,
        deliveredAt: o.deliveredAt,
        shopDue: Math.max(0, dues.get(o.userId) ?? 0),
      });
    }

    let totalDue = 0;
    let advance = 0;
    for (const d of dues.values()) d > 0 ? (totalDue += toPaisa(d)) : (advance += toPaisa(-d));
    const shown = customers.reduce((s, c) => s + toPaisa(c.due), 0);
    return {
      summary: {
        totalDue: toTaka(totalDue),
        shops: owing.length,
        shown: toTaka(shown),
        shownShops: customers.length,
        todayDue: toTaka(today.reduce((s, o) => s + toPaisa(o.due), 0)),
        todayOrders: today.length,
        advance: toTaka(advance),
      },
      customers,
      today,
      riders: riders.map((r) => ({ id: r.id, name: r.name, route: r.deliveryCode?.code ?? null })),
      routes: codes.map((c) => c.code),
    };
  }

  /** Delivery men, for "cash brought by" */
  @Get("admin/dues-riders")
  async riders(@Req() req: Request) {
    await admin(req);
    const r = await prisma.user.findMany({ where: { role: "DELIVERY_BOY" }, orderBy: { name: "asc" }, select: { id: true, name: true, deliveryCode: { select: { code: true } } } });
    return r.map((x) => ({ id: x.id, name: x.name, route: x.deliveryCode?.code ?? null }));
  }

  @Get("admin/dues/:userId")
  async one(@Req() req: Request, @Param("userId") userId: string) {
    await admin(req);
    const u = await prisma.user.findUnique({ where: { id: userId }, select: { id: true, name: true, shopName: true, phone: true, role: true } });
    if (!u || u.role !== "SHOP_OWNER") throw new NotFoundException("Customer not found.");
    const [account, orders, payments] = await Promise.all([
      customerAccount(prisma, userId),
      unpaidOrders(userId),
      prisma.payment.findMany({
        where: { userId },
        orderBy: { createdAt: "desc" },
        take: 10,
        select: { id: true, amount: true, method: true, note: true, createdAt: true, recordedById: true, order: { select: { invoiceNo: true } } },
      }),
    ]);
    return { user: u, account, orders, payments };
  }
}
