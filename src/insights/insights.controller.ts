// src/insights/insights.controller.ts
//   Product demand (admin)   GET  admin/demand?from=&to=                 every product ordered in the period
//                            GET  admin/demand/:productId?from=&to=      which shops order it, per day
//   Tiers                    GET  me/tier                                customer: my tier, this month so far, what is next
//                            GET  admin/customers/:id/tier               admin: one shop's tier
//   Personal offers          GET  admin/offers?status=&userId=           list (active / upcoming / ended / cancelled / all)
//                            POST admin/offers                           give an offer to one shop
//                            POST admin/offers/:id/cancel
//                            GET  admin/offer-products?q=                products to pick for a product offer
//                            GET  me/offers                              customer: my offers now and coming
import { BadRequestException, Body, Controller, ForbiddenException, Get, NotFoundException, Param, Post, Query, Req } from "@nestjs/common";
import type { Request } from "express";
import { prisma } from "../lib/prisma";
import { authenticate } from "../transport";
import { productDemand, productShops } from "../lib/demand";
import { myTier } from "../lib/tiers";
import { dhakaDayKey } from "../lib/dhaka-time";
import { withdrawMessage } from "../lib/customer-messages";
import { announcePersonalOffer } from "../lib/offer-messages";

const OFFSET = 6 * 3600e3;
const DAY = 864e5;

async function admin(req: Request) {
  const u = await authenticate(req);
  if (u.role !== "ADMIN") throw new ForbiddenException();
  return u;
}
async function customer(req: Request) {
  const u = await authenticate(req);
  if (u.role !== "SHOP_OWNER") throw new ForbiddenException();
  return u;
}

/** "2026-12-15" (Dhaka) → that day's start as a real moment */
function dayStart(key: string, what: string) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(key)) throw new BadRequestException(`${what} must look like 2026-12-01.`);
  const [y, m, d] = key.split("-").map(Number);
  const t = Date.UTC(y, m - 1, d) - OFFSET;
  if (Number.isNaN(t)) throw new BadRequestException(`${what} is not a real date.`);
  return new Date(t);
}

/** from / to are whole Dhaka days, both included. Default: the last 30 days up to today. */
function period(fromQ?: string, toQ?: string) {
  const today = dhakaDayKey(new Date());
  const to = new Date(dayStart(toQ || today, "To").getTime() + DAY);
  const from = fromQ ? dayStart(fromQ, "From") : new Date(to.getTime() - 30 * DAY);
  if (from >= to) throw new BadRequestException("From must be before To.");
  if (to.getTime() - from.getTime() > 366 * DAY) throw new BadRequestException("Choose at most one year.");
  return { from, to, fromKey: dhakaDayKey(from), toKey: dhakaDayKey(new Date(to.getTime() - 1)) };
}

type OfferBody = {
  userId?: string;
  kind?: string;
  percent?: number;
  minAmount?: number | null;
  productIds?: string[];
  /** Dhaka days, both included */
  fromDay?: string;
  toDay?: string;
  oneTime?: boolean;
  note?: string | null;
};

const offerStatus = (o: { startsAt: Date; endsAt: Date; cancelledAt: Date | null; oneTime: boolean; usedAt: Date | null }, now = new Date()) =>
  o.cancelledAt ? "CANCELLED" : o.oneTime && o.usedAt ? "USED" : o.endsAt <= now ? "ENDED" : o.startsAt > now ? "UPCOMING" : "ACTIVE";

async function withProducts<T extends { productIds: string[] }>(offers: T[]) {
  const ids = [...new Set(offers.flatMap((o) => o.productIds))];
  const products = ids.length ? await prisma.product.findMany({ where: { id: { in: ids } }, select: { id: true, name: true, slug: true } }) : [];
  const by = new Map(products.map((p) => [p.id, p]));
  return offers.map((o) => ({ ...o, products: o.productIds.map((id) => by.get(id)).filter((p): p is NonNullable<typeof p> => !!p) }));
}

@Controller()
export class InsightsController {
  // ------------------------------------------------------------ product demand
  @Get("admin/demand")
  async demand(@Req() req: Request, @Query("from") fromQ?: string, @Query("to") toQ?: string) {
    await admin(req);
    const p = period(fromQ, toQ);
    return { from: p.fromKey, to: p.toKey, ...(await productDemand(p.from, p.to)) };
  }

  @Get("admin/demand/:productId")
  async demandOne(@Req() req: Request, @Param("productId") productId: string, @Query("from") fromQ?: string, @Query("to") toQ?: string) {
    await admin(req);
    const p = period(fromQ, toQ);
    const product = await prisma.product.findUnique({ where: { id: productId }, select: { id: true, name: true } });
    if (!product) throw new NotFoundException("Product not found.");
    return { product, from: p.fromKey, to: p.toKey, ...(await productShops(productId, p.from, p.to)) };
  }

  // ------------------------------------------------------------ tiers
  @Get("me/tier")
  async mine(@Req() req: Request) {
    const me = await customer(req);
    return myTier(me.id);
  }

  @Get("admin/customers/:id/tier")
  async tierOfShop(@Req() req: Request, @Param("id") id: string) {
    await admin(req);
    return myTier(id);
  }

  // ------------------------------------------------------------ personal offers
  @Get("admin/offers")
  async offers(@Req() req: Request, @Query("status") status?: string, @Query("userId") userId?: string) {
    await admin(req);
    const rows = await prisma.customerOffer.findMany({
      where: userId ? { userId } : {},
      orderBy: { createdAt: "desc" },
      take: 500,
      include: { user: { select: { id: true, name: true, shopName: true, phone: true } } },
    });
    const now = new Date();
    const uses = await prisma.order.findMany({
      where: { personalOfferIds: { hasSome: rows.map((r) => r.id) } },
      select: { personalOfferIds: true, status: true },
    });
    const list = (await withProducts(rows)).map((o) => ({
      ...o,
      status: offerStatus(o, now),
      orders: uses.filter((u) => u.personalOfferIds.includes(o.id) && u.status !== "CANCELLED").length,
    }));
    return status && status !== "ALL" ? list.filter((o) => o.status === status) : list;
  }

  @Post("admin/offers")
  async give(@Req() req: Request, @Body() b: OfferBody) {
    const me = await admin(req);
    const user = b?.userId ? await prisma.user.findUnique({ where: { id: b.userId }, select: { role: true } }) : null;
    if (!user || user.role !== "SHOP_OWNER") throw new BadRequestException("Choose a shop.");
    if (b.kind !== "ORDER" && b.kind !== "PRODUCT") throw new BadRequestException("Choose the kind of offer.");
    const percent = Number(b.percent);
    if (!Number.isFinite(percent) || percent <= 0 || percent > 50) throw new BadRequestException("Discount: enter more than 0, up to 50 %.");
    let minAmount: number | null = null;
    if (b.kind === "ORDER" && b.minAmount !== undefined && b.minAmount !== null && String(b.minAmount) !== "") {
      minAmount = Number(b.minAmount);
      if (!Number.isFinite(minAmount) || minAmount < 0) throw new BadRequestException("Minimum order: 0 or more.");
    }
    let productIds: string[] = [];
    if (b.kind === "PRODUCT") {
      productIds = [...new Set((b.productIds ?? []).filter((x): x is string => typeof x === "string"))];
      if (!productIds.length) throw new BadRequestException("Pick at least one product.");
      if (productIds.length > 200) throw new BadRequestException("At most 200 products in one offer.");
      const found = await prisma.product.count({ where: { id: { in: productIds } } });
      if (found !== productIds.length) throw new BadRequestException("Some products were not found.");
    }
    const today = dhakaDayKey(new Date());
    const startsAt = dayStart(b.fromDay || today, "From");
    const endsAt = new Date(dayStart(b.toDay || b.fromDay || today, "To").getTime() + DAY);
    if (endsAt <= startsAt) throw new BadRequestException("The last day must be on or after the first day.");
    if (endsAt <= new Date()) throw new BadRequestException("The offer would already be over.");
    if (endsAt.getTime() - startsAt.getTime() > 92 * DAY) throw new BadRequestException("An offer can run at most 3 months.");
    const offer = await prisma.customerOffer.create({
      data: {
        userId: b.userId!,
        kind: b.kind,
        percent: Math.round(percent * 100) / 100,
        minAmount,
        productIds,
        startsAt,
        endsAt,
        oneTime: b.oneTime === true,
        note: b.note?.trim() || null,
        createdById: me.id,
      },
    });
    const given = (await withProducts([offer]))[0];
    await announcePersonalOffer(offer, given.products.map((p) => p.name));
    return given;
  }

  @Post("admin/offers/:id/cancel")
  async cancel(@Req() req: Request, @Param("id") id: string) {
    await admin(req);
    const o = await prisma.customerOffer.findUnique({ where: { id } });
    if (!o) throw new NotFoundException("Offer not found.");
    if (o.cancelledAt) return o;
    // orders already processed with it keep it (their terms are written on them)
    const cancelled = await prisma.customerOffer.update({ where: { id }, data: { cancelledAt: new Date() } });
    await withdrawMessage("PERSONAL_OFFER", id);
    return cancelled;
  }

  @Get("admin/offer-products")
  async offerProducts(@Req() req: Request, @Query("q") q?: string) {
    await admin(req);
    const text = (q ?? "").trim();
    return prisma.product.findMany({
      where: {
        status: true,
        sellPrice: { gt: 0 },
        ...(text
          ? { OR: [{ name: { contains: text, mode: "insensitive" } }, { generic: { name: { contains: text, mode: "insensitive" } } }, { brand: { name: { contains: text, mode: "insensitive" } } }] }
          : {}),
      },
      orderBy: { name: "asc" },
      take: 30,
      select: { id: true, name: true, sellPrice: true, brand: { select: { name: true } } },
    });
  }

  @Get("me/offers")
  async myOffers(@Req() req: Request) {
    const me = await customer(req);
    const now = new Date();
    const rows = await prisma.customerOffer.findMany({
      where: { userId: me.id, cancelledAt: null, endsAt: { gt: now } },
      orderBy: { startsAt: "asc" },
      select: { id: true, kind: true, percent: true, minAmount: true, productIds: true, startsAt: true, endsAt: true, oneTime: true, usedAt: true },
    });
    return (await withProducts(rows.filter((o) => !(o.oneTime && o.usedAt)))).map((o) => ({ ...o, status: o.startsAt > now ? "UPCOMING" : "ACTIVE" }));
  }
}
