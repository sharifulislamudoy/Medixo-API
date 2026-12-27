// src/notifications/notifications.controller.ts
//   Customer: my notifications + unread count          GET  notifications
//             mark read (all, or the ids given)        POST notifications/read  {ids?}
//             one-time ticket for the live socket      POST notifications/socket-ticket
//             ticket for offers and notices to all     POST notifications/customers-ticket
//             phone notifications                      GET  push/key, POST push/subscribe
//   Admin:    reviews with summary and star filter     GET  admin/reviews?stars=&q=
import { BadRequestException, Body, Controller, ForbiddenException, Get, Post, Query, Req, ServiceUnavailableException } from "@nestjs/common";
import { phoneSearch } from "../lib/phone";
import type { Request } from "express";
import { Prisma } from "@prisma/client";
import { prisma } from "../lib/prisma";
import { authenticate } from "../transport";
import { listNotifications } from "../lib/notifications";
import { issueTicket } from "../lib/realtime";
import { markMessagesSeen } from "../lib/customer-messages";
import { pushPublicKey, readSubscription, saveSubscription } from "../lib/push";

async function customer(req: Request) {
  const u = await authenticate(req);
  if (u.role !== "SHOP_OWNER") throw new ForbiddenException();
  return u;
}

@Controller()
export class NotificationsController {
  @Get("notifications")
  async list(@Req() req: Request) {
    const me = await customer(req);
    return listNotifications(me.id);
  }

  @Post("notifications/read")
  async read(@Req() req: Request, @Body() b: { ids?: unknown }) {
    const me = await customer(req);
    const ids = Array.isArray(b?.ids) ? b.ids.filter((x): x is string => typeof x === "string").slice(0, 100) : null;
    const r = await prisma.notification.updateMany({
      where: { userId: me.id, readAt: null, ...(ids ? { id: { in: ids } } : {}) },
      data: { readAt: new Date() },
    });
    // offers and notices are marked together, when the bell is opened
    if (!ids) await markMessagesSeen(me.id);
    return { marked: r.count };
  }

  @Post("notifications/socket-ticket")
  async ticket(@Req() req: Request) {
    const me = await customer(req);
    const t = issueTicket(`user:${me.id}`);
    // live updates not set up: the bell keeps checking on its timer
    if (!t) throw new ServiceUnavailableException("Live updates are not configured.");
    return t;
  }

  @Post("notifications/customers-ticket")
  async customersTicket(@Req() req: Request) {
    await customer(req);
    const t = issueTicket("customers");
    if (!t) throw new ServiceUnavailableException("Live updates are not configured.");
    return t;
  }

  @Get("push/key")
  async pushKey(@Req() req: Request) {
    await customer(req);
    return { publicKey: await pushPublicKey() };
  }

  @Post("push/subscribe")
  async subscribe(@Req() req: Request, @Body() b: unknown) {
    const me = await customer(req);
    const s = readSubscription(b);
    if (!s) throw new BadRequestException("This browser cannot get notifications.");
    await saveSubscription(me.id, s);
    return { ok: true };
  }

  @Get("admin/reviews")
  async reviews(@Req() req: Request, @Query("stars") starsQ?: string, @Query("q") q?: string) {
    const u = await authenticate(req);
    if (u.role !== "ADMIN") throw new ForbiddenException();
    const stars = Number(starsQ);
    const search = (q ?? "").trim();
    const where: Prisma.OrderWhereInput = {
      reviewRating: Number.isInteger(stars) && stars >= 1 && stars <= 5 ? stars : { not: null },
      ...(search
        ? {
            OR: [
              { invoiceNo: { contains: search, mode: "insensitive" } },
              { user: { shopName: { contains: search, mode: "insensitive" } } },
              { user: { name: { contains: search, mode: "insensitive" } } },
              { user: { phone: { contains: phoneSearch(search) ?? search } } },
            ],
          }
        : {}),
    };
    const [rows, dist, delivered30, rated30] = await Promise.all([
      prisma.order.findMany({
        where,
        orderBy: [{ reviewedAt: { sort: "desc", nulls: "last" } }, { deliveryDate: "desc" }],
        take: 300,
        select: {
          id: true,
          invoiceNo: true,
          reviewRating: true,
          reviewComment: true,
          reviewedAt: true,
          deliveryDate: true,
          totalAmount: true,
          user: { select: { id: true, name: true, phone: true, shopName: true } },
        },
      }),
      prisma.order.groupBy({ by: ["reviewRating"], where: { reviewRating: { not: null } }, _count: { _all: true } }),
      prisma.order.count({ where: { status: "DELIVERED", deliveryDate: { gte: new Date(Date.now() - 30 * 864e5) } } }),
      prisma.order.count({
        where: { status: "DELIVERED", reviewRating: { not: null }, deliveryDate: { gte: new Date(Date.now() - 30 * 864e5) } },
      }),
    ]);
    const counts = [1, 2, 3, 4, 5].map((s) => dist.find((d) => d.reviewRating === s)?._count._all ?? 0);
    const total = counts.reduce((a, b) => a + b, 0);
    const average = total ? Math.round((counts.reduce((a, c, i) => a + c * (i + 1), 0) / total) * 10) / 10 : 0;
    return {
      summary: { total, average, counts, delivered30, rated30 },
      reviews: rows,
    };
  }
}
