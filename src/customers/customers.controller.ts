// src/customers/customers.controller.ts
//   Customer: my points, month / day totals, rank, due            GET  me/stats
//   Anyone:   offer terms (shown in the app)                       GET  public/settings
//   Admin:    offer + activity settings                            GET/PUT admin/settings
//             every shop: amounts, activity status, due, points    GET  admin/customers/insights
//             one shop: months, days, payments, orders             GET  admin/customers/:id
//             record a payment (bank / cash at office), delete one POST admin/customers/:id/payments, DELETE admin/payments/:id
import { BadRequestException, Body, Controller, Delete, ForbiddenException, Get, NotFoundException, Param, Post, Put, Query, Req } from "@nestjs/common";
import { phoneSearch } from "../lib/phone";
import type { Request } from "express";
import { Prisma } from "@prisma/client";
import { prisma } from "../lib/prisma";
import { authenticate } from "../transport";
import { toPaisa, toTaka } from "../lib/invoice";
import { DEFAULT_SETTINGS, SettingsError, getAppSettings, readSettings } from "../lib/offers";
import { customerAccount, dueByCustomer, lockCustomer, paidPerOrder, syncPaymentStatus } from "../lib/payments";
import { receivePayment, type ReceiveBody } from "../lib/receive-payment";
import { tierRank, tiersFor } from "../lib/tiers";
import { TAKA_PER_POINT, activityOf, customerStats, pointsFor, type ActivityStatus } from "../lib/customer-stats";
import { addMonths, dhakaDayKey, dhakaMonthKey, dhakaMonthRange } from "../lib/dhaka-time";

const DAY = 24 * 3600 * 1000;
const OFFSET = 6 * 3600 * 1000;

async function admin(req: Request) {
  const u = await authenticate(req);
  if (u.role !== "ADMIN") throw new ForbiddenException();
  return u;
}

/** "2026-12-01" (Dhaka day) → its start; end = next day's start */
function dayStart(key: string) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(key)) throw new BadRequestException("Dates must look like 2026-12-01.");
  const [y, m, d] = key.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, d) - OFFSET);
}

const monthOrBad = (m?: string) => {
  if (!m) return undefined;
  if (!/^\d{4}-\d{2}$/.test(m)) throw new BadRequestException("Month must look like 2026-12.");
  return m;
};

@Controller()
export class CustomersController {
  @Get("me/stats")
  async myStats(@Req() req: Request, @Query("month") month?: string) {
    const u = await authenticate(req);
    if (u.role !== "SHOP_OWNER") throw new ForbiddenException();
    const [stats, account, settings] = await Promise.all([
      customerStats(prisma, u.id, { month: monthOrBad(month), months: 6, maskOthers: true }),
      customerAccount(prisma, u.id),
      getAppSettings(prisma),
    ]);
    return { ...stats, due: Math.max(0, account.due), advance: Math.max(0, -account.due), offer: publicSettings(settings) };
  }

  @Get("public/settings")
  async publicSettings() {
    return publicSettings(await getAppSettings(prisma));
  }

  /** Companies for the app's search: only those with products customers can see and order */
  @Get("public/brands")
  async brands() {
    const rows = await prisma.product.groupBy({
      by: ["brandId"],
      where: { status: true, sellPrice: { gt: 0 }, brandId: { not: null } },
      _count: { _all: true },
    });
    const names = await prisma.brand.findMany({ where: { id: { in: rows.map((r) => r.brandId!) } }, select: { id: true, name: true } });
    const count = new Map(rows.map((r) => [r.brandId, r._count._all]));
    return names.map((b) => ({ id: b.id, name: b.name, count: count.get(b.id) ?? 0 })).sort((a, b) => a.name.localeCompare(b.name));
  }

  @Get("admin/settings")
  async settings(@Req() req: Request) {
    await admin(req);
    return getAppSettings(prisma);
  }

  @Put("admin/settings")
  async saveSettings(@Req() req: Request, @Body() b: Record<string, unknown>) {
    await admin(req);
    const { invoicePhone } = await getAppSettings(prisma);
    let v;
    try {
      v = readSettings({ ...DEFAULT_SETTINGS, ...b }, invoicePhone);
    } catch (e) {
      if (e instanceof SettingsError) throw new BadRequestException(e.message);
      throw e;
    }
    await prisma.appSettings.upsert({ where: { id: "default" }, update: v, create: { id: "default", ...v } });
    return getAppSettings(prisma);
  }

  /**
   * Every shop with: amount in the chosen dates, this / last month, last order, activity status, due, points.
   * from / to: Dhaka dates (to included). Default: this month so far.
   */
  @Get("admin/customers/insights")
  async insights(
    @Req() req: Request,
    @Query() q: { from?: string; to?: string; status?: string; q?: string; due?: string; tier?: string; tierDown?: string; sort?: string; dir?: string },
  ) {
    await admin(req);
    const settings = await getAppSettings(prisma);
    const now = new Date();
    const thisKey = dhakaMonthKey(now);
    const from = q.from ? dayStart(q.from) : dhakaMonthRange(thisKey).start;
    const to = q.to ? new Date(dayStart(q.to).getTime() + DAY) : new Date(dayStart(dhakaDayKey(now)).getTime() + DAY);
    if (to <= from) throw new BadRequestException("'To' must be on or after 'From'.");
    const thisM = dhakaMonthRange(thisKey);
    const lastM = dhakaMonthRange(addMonths(thisKey, -1));
    const d30 = new Date(now.getTime() - 30 * DAY);
    const d120 = new Date(now.getTime() - 120 * DAY);

    const sumBy = (where: Prisma.OrderWhereInput) =>
      prisma.order.groupBy({ by: ["userId"], where: { status: "DELIVERED", ...where }, _sum: { totalAmount: true }, _count: { _all: true } });
    const [users, span, range, thisMonth, lastMonth, last30, prev90, life, before90, dues] = await Promise.all([
      prisma.user.findMany({
        where: { role: "SHOP_OWNER" },
        select: { id: true, name: true, shopName: true, phone: true, address: true, status: true, createdAt: true },
      }),
      prisma.order.groupBy({ by: ["userId"], where: { status: { not: "CANCELLED" } }, _min: { orderDate: true }, _max: { orderDate: true }, _count: { _all: true } }),
      sumBy({ orderDate: { gte: from, lt: to } }),
      sumBy({ orderDate: { gte: thisM.start, lt: thisM.end } }),
      sumBy({ orderDate: { gte: lastM.start, lt: lastM.end } }),
      sumBy({ orderDate: { gte: d30 } }),
      sumBy({ orderDate: { gte: d120, lt: d30 } }),
      sumBy({}),
      // orders in the 90 days up to each shop's last order (= was it a regular?)
      prisma.$queryRaw<{ userId: string; n: bigint }[]>`
        SELECT o."userId", COUNT(*) AS n
        FROM "Order" o
        JOIN (SELECT "userId", MAX("orderDate") AS last FROM "Order" WHERE status <> 'CANCELLED' GROUP BY "userId") l ON l."userId" = o."userId"
        WHERE o.status <> 'CANCELLED' AND o."orderDate" > l.last - INTERVAL '90 days'
        GROUP BY o."userId"`,
      dueByCustomer(prisma),
    ]);
    const tierInfo = await tiersFor(users.map((u) => u.id), now);
    const map = <T extends { userId: string }>(rows: T[]) => new Map(rows.map((r) => [r.userId, r]));
    const S = map(span), R = map(range), T = map(thisMonth), L = map(lastMonth), D30 = map(last30), P90 = map(prev90), LIFE = map(life);
    const B90 = new Map(before90.map((r) => [r.userId, Number(r.n)]));
    const amount = (r?: { _sum: { totalAmount: number | null } }) => toTaka(toPaisa(r?._sum.totalAmount ?? 0));

    let rows = users.map((u) => {
      const s = S.get(u.id);
      const thisTotal = amount(T.get(u.id));
      const lastTotal = amount(L.get(u.id));
      const status: ActivityStatus = activityOf(
        {
          firstOrderAt: s?._min.orderDate ?? null,
          lastOrderAt: s?._max.orderDate ?? null,
          ordersBeforeLast90: B90.get(u.id) ?? 0,
          last30: amount(D30.get(u.id)),
          prev90: amount(P90.get(u.id)),
        },
        settings.inactiveAfterDays,
        now,
      );
      const last = s?._max.orderDate ?? null;
      return {
        id: u.id,
        name: u.name,
        shopName: u.shopName,
        phone: u.phone,
        address: u.address,
        accountStatus: u.status,
        joinedAt: u.createdAt,
        rangeTotal: amount(R.get(u.id)),
        rangeOrders: R.get(u.id)?._count._all ?? 0,
        thisMonth: thisTotal,
        lastMonth: lastTotal,
        // change of this month against the whole of last month (this month is not finished)
        change: lastTotal > 0 ? Math.round(((thisTotal - lastTotal) / lastTotal) * 1000) / 10 : null,
        usualMonth: toTaka(Math.round(toPaisa(amount(P90.get(u.id))) / 3)),
        lastOrderAt: last,
        daysSinceLastOrder: last ? Math.floor((now.getTime() - last.getTime()) / DAY) : null,
        orders: s?._count._all ?? 0,
        lifetime: amount(LIFE.get(u.id)),
        points: pointsFor(amount(LIFE.get(u.id))),
        due: Math.max(0, dues.get(u.id) ?? 0),
        advance: Math.max(0, -(dues.get(u.id) ?? 0)),
        status,
        // tier = last finished month; soFar = this month until now; change = last month vs the one before
        tier: tierInfo.tiers.get(u.id)?.tier ?? "NONE",
        tierSoFar: tierInfo.tiers.get(u.id)?.soFar ?? "NONE",
        tierChange: tierInfo.tiers.get(u.id)?.change ?? "SAME",
        tierRank: tierRank(tierInfo.tiers.get(u.id)?.tier ?? "NONE"),
      };
    });
    const tierCounts = rows.reduce<Record<string, number>>((c, r) => ((c[r.tier] = (c[r.tier] ?? 0) + 1), c), {});
    const tierDown = rows.filter((r) => r.tierChange === "DOWN").length;
    const counts = rows.reduce<Record<string, number>>((c, r) => ((c[r.status] = (c[r.status] ?? 0) + 1), c), {});
    const totals = {
      due: toTaka(rows.reduce((s, r) => s + toPaisa(r.due), 0)),
      withDue: rows.filter((r) => r.due > 0).length,
      range: toTaka(rows.reduce((s, r) => s + toPaisa(r.rangeTotal), 0)),
    };
    if (q.status) rows = rows.filter((r) => r.status === q.status);
    if (q.due === "1") rows = rows.filter((r) => r.due > 0);
    if (q.tier) rows = rows.filter((r) => r.tier === q.tier);
    if (q.tierDown === "1") rows = rows.filter((r) => r.tierChange === "DOWN");
    const text = q.q?.trim().toLowerCase();
    // a phone typed as +880…, with spaces, etc. still finds the shop
    const ph = text ? phoneSearch(text) : null;
    if (text) rows = rows.filter((r) => [r.name, r.shopName, r.phone, r.address].some((v) => v?.toLowerCase().includes(text)) || (!!ph && r.phone.includes(ph)));
    const key = (q.sort ?? "rangeTotal") as keyof (typeof rows)[number];
    const sign = q.dir === "asc" ? 1 : -1;
    rows.sort((a, b) => {
      const x = a[key] as unknown, y = b[key] as unknown;
      if (x == null && y == null) return 0;
      if (x == null) return 1;
      if (y == null) return -1;
      const xv = x instanceof Date ? x.getTime() : (x as number | string);
      const yv = y instanceof Date ? y.getTime() : (y as number | string);
      return xv < yv ? -sign : xv > yv ? sign : 0;
    });
    return { from: dhakaDayKey(from), to: dhakaDayKey(new Date(to.getTime() - 1)), counts, tierCounts, tierDown, tierRules: tierInfo.rules, totals, inactiveAfterDays: settings.inactiveAfterDays, customers: rows };
  }

  @Get("admin/customers/:id")
  async customer(@Req() req: Request, @Param("id") id: string, @Query("month") month?: string) {
    await admin(req);
    const user = await prisma.user.findUnique({
      where: { id },
      select: { id: true, name: true, shopName: true, phone: true, email: true, address: true, role: true, createdAt: true },
    });
    if (!user || user.role !== "SHOP_OWNER") throw new NotFoundException("Customer not found.");
    const [stats, account, paid, payments, orders] = await Promise.all([
      customerStats(prisma, id, { month: monthOrBad(month), months: 24, maskOthers: false }),
      customerAccount(prisma, id),
      paidPerOrder(prisma, id),
      prisma.payment.findMany({ where: { userId: id }, orderBy: { createdAt: "desc" }, take: 200, include: { order: { select: { invoiceNo: true } } } }),
      prisma.order.findMany({
        where: { userId: id },
        orderBy: { orderDate: "desc" },
        take: 100,
        select: { id: true, invoiceNo: true, orderDate: true, status: true, paymentStatus: true, totalAmount: true, reviewRating: true, reviewComment: true },
      }),
    ]);
    const collectors = await prisma.user.findMany({
      where: { id: { in: [...new Set(payments.flatMap((p) => [p.collectedById, p.recordedById]).filter((x): x is string => !!x))] } },
      select: { id: true, name: true, role: true },
    });
    const who = new Map(collectors.map((c) => [c.id, c]));
    return {
      user,
      stats,
      account,
      payments: payments.map((p) => ({
        ...p,
        collectedBy: p.collectedById ? who.get(p.collectedById) ?? null : null,
        recordedBy: p.recordedById ? who.get(p.recordedById) ?? null : null,
      })),
      orders: orders.map((o) => ({ ...o, paid: o.status === "DELIVERED" ? paid.get(o.id) ?? 0 : 0 })),
    };
  }

  /**
   * Money received by the office:
   *   method BANK  bank / mobile banking
   *   method CASH  cash at the office, or cash a delivery man brought (viaRiderId)
   * full: true      = everything that is due (of the order if orderId is given, else of the shop)
   * orderId         = pay that order first (anything over goes to the oldest due)
   * noAdvance: true = refuse more than is due (the Dues page); without it an advance is allowed
   */
  @Post("admin/customers/:id/payments")
  async addPayment(@Req() req: Request, @Param("id") id: string, @Body() b: ReceiveBody) {
    const me = await admin(req);
    return receivePayment(me.id, id, b);
  }

  /** For a payment entered by mistake. The orders' paid / due follow at once. */
  @Delete("admin/payments/:id")
  async deletePayment(@Req() req: Request, @Param("id") id: string) {
    await admin(req);
    const p = await prisma.payment.findUnique({ where: { id }, select: { userId: true } });
    if (!p) throw new NotFoundException("Payment not found.");
    return prisma.$transaction(async (tx) => {
      await lockCustomer(tx, p.userId);
      await tx.payment.delete({ where: { id } });
      await syncPaymentStatus(tx, p.userId);
      return { account: await customerAccount(tx, p.userId) };
    });
  }
}

function publicSettings(s: Awaited<ReturnType<typeof getAppSettings>>) {
  return {
    orderOfferMin: s.orderOfferMin,
    orderOfferPercent: s.orderOfferPercent,
    monthlyOfferEnabled: s.monthlyOfferEnabled,
    monthlyOfferMin: s.monthlyOfferMin,
    monthlyOfferPercent: s.monthlyOfferPercent,
    takaPerPoint: TAKA_PER_POINT,
  };
}
