// Admin > Delivery codes > "Give extra code": a delivery man is absent, so another one takes some (or all)
// of his route's deliveries on top of his own. Only the orders the admin ticks move, one by one (OrderRider);
// the orders keep their delivery code, so dues and profit per route do not change.
//   GET  admin/delivery/sharing                 delivery men, and the extra codes they carry now
//   GET  admin/delivery/sharing/orders?codeId=  today's open deliveries of one code, and who has each
//   POST admin/delivery/sharing                 {orderIds, riderId}; riderId null = back to the route
import { BadRequestException, Body, ConflictException, Controller, ForbiddenException, Get, Post, Query, Req } from "@nestjs/common";
import { Prisma } from "@prisma/client";
import type { Request } from "express";
import { prisma } from "../lib/prisma";
import { toPaisa, toTaka } from "../lib/invoice";
import { dhakaDayStart } from "../lib/dhaka-time";
import { authenticate } from "../transport";

async function admin(req: Request) {
  const user = await authenticate(req);
  if (user.role !== "ADMIN") throw new ForbiddenException();
  return user;
}

@Controller("admin/delivery/sharing")
export class SharingController {
  @Get()
  async summary(@Req() req: Request) {
    await admin(req);
    const [riders, pinned] = await Promise.all([
      prisma.user.findMany({
        where: { role: "DELIVERY_BOY", status: "APPROVED" },
        orderBy: { name: "asc" },
        select: { id: true, name: true, deliveryCode: { select: { id: true, code: true } } },
      }),
      prisma.orderRider.findMany({
        where: { order: { status: { in: ["PROCESSING", "SHIPPED"] } } },
        select: { riderId: true, order: { select: { id: true, totalAmount: true, deliveryCode: { select: { id: true, code: true } } } } },
      }),
    ]);
    return riders.map((r) => {
      const extra = new Map<string, { codeId: string; code: string; orderIds: string[]; paisa: number }>();
      for (const p of pinned) {
        const code = p.order.deliveryCode;
        if (p.riderId !== r.id || !code || code.id === r.deliveryCode?.id) continue;
        const e = extra.get(code.id) ?? { codeId: code.id, code: code.code, orderIds: [], paisa: 0 };
        e.orderIds.push(p.order.id);
        e.paisa += toPaisa(p.order.totalAmount);
        extra.set(code.id, e);
      }
      return {
        id: r.id,
        name: r.name,
        code: r.deliveryCode,
        extra: [...extra.values()].sort((a, b) => a.code.localeCompare(b.code)).map(({ paisa, ...e }) => ({ ...e, amount: toTaka(paisa) })),
      };
    });
  }

  /** Today's deliveries still to make: out for delivery, and ready for today (or late) but not dispatched yet */
  @Get("orders")
  async orders(@Req() req: Request, @Query("codeId") codeId?: string) {
    await admin(req);
    if (!codeId) throw new BadRequestException("Select a delivery code.");
    const tomorrow = new Date(dhakaDayStart().getTime() + 24 * 3600 * 1000);
    const [owner, orders] = await Promise.all([
      prisma.user.findFirst({ where: { role: "DELIVERY_BOY", deliveryCodeId: codeId }, select: { id: true, name: true } }),
      prisma.order.findMany({
        where: {
          deliveryCodeId: codeId,
          OR: [{ status: "SHIPPED" }, { status: "PROCESSING", OR: [{ deliverySlot: null }, { deliveryDate: { lt: tomorrow } }] }],
        },
        orderBy: [{ status: "desc" }, { customerShopName: "asc" }, { orderDate: "asc" }],
        select: {
          id: true, invoiceNo: true, status: true, deliverySlot: true, totalAmount: true, customerName: true, customerShopName: true, customerPhone: true, customerAddress: true,
          _count: { select: { items: true } },
          assignedRider: { select: { rider: { select: { id: true, name: true } } } },
        },
      }),
    ]);
    return orders.map(({ _count, assignedRider, ...o }) => ({ ...o, items: _count.items, rider: assignedRider?.rider ?? owner }));
  }

  @Post()
  async give(@Req() req: Request, @Body() b: { orderIds?: unknown; riderId?: unknown }) {
    const me = await admin(req);
    const ids = Array.isArray(b?.orderIds) ? [...new Set(b.orderIds)] : [];
    if (!ids.length || ids.length > 1000 || !ids.every((x): x is string => typeof x === "string")) throw new BadRequestException("Select at least one delivery.");
    const riderId = b.riderId;
    if (riderId !== null && typeof riderId !== "string") throw new BadRequestException("Select a delivery man.");

    return prisma.$transaction(async (tx) => {
      const rider = riderId ? await tx.user.findUnique({ where: { id: riderId }, select: { role: true, status: true, deliveryCodeId: true } }) : null;
      if (riderId && (rider?.role !== "DELIVERY_BOY" || rider.status !== "APPROVED")) throw new BadRequestException("Select an approved delivery man.");
      // Lock the orders: a delivery being finished right now is either done first (refused here) or sees the change
      const orders = await tx.$queryRaw<{ id: string; status: string; deliveryCodeId: string | null }[]>`
        SELECT id, status::text AS status, "deliveryCodeId" FROM "Order" WHERE id IN (${Prisma.join(ids)}) ORDER BY id FOR UPDATE`;
      if (orders.length !== ids.length || orders.some((o) => o.status !== "PROCESSING" && o.status !== "SHIPPED"))
        throw new ConflictException("Some deliveries are already finished or changed. Nothing was moved: check the list again.");
      await tx.orderRider.deleteMany({ where: { orderId: { in: ids } } });
      // on his own code no pin is needed
      const pin = riderId ? orders.filter((o) => !o.deliveryCodeId || o.deliveryCodeId !== rider!.deliveryCodeId) : [];
      if (pin.length) await tx.orderRider.createMany({ data: pin.map((o) => ({ orderId: o.id, riderId: riderId as string, assignedById: me.id })) });
      return { ok: true, count: ids.length };
    });
  }
}
