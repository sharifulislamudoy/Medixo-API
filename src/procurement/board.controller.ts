import {
  BadRequestException,
  Body,
  ConflictException,
  Controller,
  ForbiddenException,
  Get,
  GoneException,
  NotFoundException,
  Param,
  Post,
  Req,
  UnauthorizedException,
} from "@nestjs/common";
import type { Request } from "express";
import { Prisma } from "@prisma/client";
import { prisma } from "../lib/prisma";
import { authenticate } from "../transport";
import { needsByProduct } from "../lib/procurement-math";
import { keptQty, toPaisa } from "../lib/invoice";
import { LIVE_KEY, allocateItem, closeExpired, currentList } from "../lib/buying";
import { buyingChanged } from "../lib/realtime";
import {
  changeAccess,
  emailAddress,
  sendCode,
  sessionKey,
  vendorSession,
  verifyCode,
} from "./vendor-auth";

const boardFields = {
  id: true,
  prNumber: true,
  status: true,
  expiresAt: true,
  publicKey: true,
};
async function admin(req: Request) {
  if ((await authenticate(req)).role !== "ADMIN")
    throw new ForbiddenException();
}
/** The supplier link is fixed: /supplier → key "live". Old per-list links are retired. */
function live(key: string) {
  if (key !== LIVE_KEY) throw new GoneException("This link is no longer used. Open /supplier.");
}
function money(input: unknown) {
  const value = String(input);
  if (!/^\d{1,10}(\.\d{1,2})?$/.test(value))
    throw new BadRequestException(
      "Use a positive rate with up to two decimal places.",
    );
  const rate = new Prisma.Decimal(value);
  if (rate.lte(0)) throw new BadRequestException("Rate must be positive.");
  return rate;
}
@Controller()
export class BoardController {
  @Post("admin/vendors/:id/bid-access")
  async access(
    @Req() req: Request,
    @Param("id") id: string,
    @Body() body: { email: string | null },
  ) {
    await admin(req);
    await changeAccess(
      id,
      body.email === null ? null : emailAddress(body.email),
    );
    return { ok: true };
  }
  @Get("admin/procurement-boards/:id")
  async monitor(@Req() req: Request, @Param("id") id: string) {
    await admin(req);
    return prisma.procurement.findUniqueOrThrow({
      where: { id },
      select: {
        ...boardFields,
        state: true,
        opensAt: true,
        closedAt: true,
        createdAt: true,
        sourceOrderIds: true,
        items: {
          select: {
            id: true,
            snapshotName: true,
            snapshotSku: true,
            unit: true,
            orderQuantity: true,
            mrp: true,
            sellPrice: true,
            costPrice: true,
            requiredQuantity: true,
            remaining: true,
            currentRate: true,
            breakEvenPrice: true,
            expectedCost: true,
            product: { select: { image: true, stock: { select: { quantity: true } } } },
            offers: {
              orderBy: [{ rate: "asc" }, { createdAt: "asc" }],
              select: {
                id: true,
                vendorName: true,
                allocated: true,
                shortQuantity: true,
                // exchangeId set = boxes sent back for exchange (negative) or their replacement
                entries: { select: { quantity: true, exchangeId: true } },
                exchanges: {
                  orderBy: { createdAt: "desc" },
                  select: { id: true, quantity: true, replacedQuantity: true, status: true, note: true, createdAt: true },
                },
                rate: true,
                quantity: true,
                createdAt: true,
              },
            },
          },
        },
      },
    });
  }
  /**
   * Session result for one procurement: for every product, what the customers kept and paid,
   * what we received and paid suppliers, and the profit. Every received box gets the same
   * average rate (one rule), and money is split in paisa so cost of sold + left in stock = paid, exactly.
   */
  @Get("admin/procurement-boards/:id/report")
  async report(@Req() req: Request, @Param("id") id: string) {
    await admin(req);
    const board = await prisma.procurement.findUniqueOrThrow({
      where: { id },
      select: {
        prNumber: true,
        sourceOrderIds: true,
        items: {
          select: {
            productId: true,
            snapshotName: true,
            breakEvenPrice: true,
            expectedCost: true,
            product: { select: { costPrice: true } },
            offers: { select: { entries: { select: { quantity: true, amount: true } } } },
          },
        },
      },
    });
    const orders = await prisma.order.findMany({
      where: { id: { in: board.sourceOrderIds } },
      select: { status: true, offerPercent: true, offerMinAmount: true, bonusPercent: true, personalPercent: true, personalMinAmount: true, items: true },
    });
    const needs = needsByProduct(orders, () => null);
    const rows = board.items.map((item) => {
      const lines = orders.filter((o) => o.status !== "CANCELLED").flatMap((o) => o.items).filter((l) => l.productId === item.productId);
      const sum = (f: (l: (typeof lines)[number]) => number) => lines.reduce((s, l) => s + f(l), 0);
      const kept = sum(keptQty);
      const entries = item.offers.flatMap((o) => o.entries);
      const receivedQty = entries.reduce((s, e) => s + (e.quantity ?? 0), 0);
      const paidPaisa = entries.reduce((s, e) => s + toPaisa(Number(e.amount)), 0);
      const revenuePaisa = needs.get(item.productId)?.revenuePaisa ?? 0;
      const fallback = item.expectedCost ?? item.product.costPrice;
      let costOfKeptPaisa: number;
      let leftInStockPaisa = 0;
      let estimated = false;
      if (receivedQty >= kept) {
        costOfKeptPaisa = receivedQty ? Math.round((paidPaisa * kept) / receivedQty) : 0;
        leftInStockPaisa = paidPaisa - costOfKeptPaisa;
      } else {
        // Some boxes came from earlier stock: valued at the expected cost
        costOfKeptPaisa = paidPaisa + (kept - receivedQty) * toPaisa(fallback);
        estimated = true;
      }
      return {
        productId: item.productId,
        name: item.snapshotName,
        ordered: sum((l) => l.quantity),
        kept,
        short: sum((l) => l.shortQuantity),
        missing: sum((l) => l.missingQuantity),
        customerReturned: sum((l) => l.returnedQuantity),
        ourFaultReturned: sum((l) => l.faultReturnQuantity),
        receivedQty,
        leftInStockQty: Math.max(0, receivedQty - kept),
        averageBuyRate: receivedQty ? Math.round(paidPaisa / receivedQty) / 100 : null,
        breakEvenPrice: item.breakEvenPrice,
        expectedCost: item.expectedCost,
        revenue: revenuePaisa / 100,
        paidToSuppliers: paidPaisa / 100,
        costOfKept: costOfKeptPaisa / 100,
        leftInStockValue: leftInStockPaisa / 100,
        profit: (revenuePaisa - costOfKeptPaisa) / 100,
        estimated,
      };
    });
    const total = (k: "revenue" | "paidToSuppliers" | "costOfKept" | "leftInStockValue" | "profit") =>
      rows.reduce((s, r) => s + toPaisa(r[k]), 0) / 100;
    return {
      prNumber: board.prNumber,
      rows,
      totals: {
        revenue: total("revenue"),
        paidToSuppliers: total("paidToSuppliers"),
        costOfKept: total("costOfKept"),
        leftInStockValue: total("leftInStockValue"),
        profit: total("profit"),
      },
    };
  }
  // ---- Supplier side: ONE fixed link (/supplier → key "live") showing whatever list is open now ----
  @Post("supplier/:key/send")
  async send(@Param("key") key: string, @Body() body: { email: string }) {
    live(key);
    return sendCode(emailAddress(body.email));
  }
  @Post("supplier/:key/verify")
  async verify(@Param("key") key: string, @Body() body: { email: string; code: string }) {
    live(key);
    return verifyCode(emailAddress(body.email), body.code);
  }
  @Post("supplier/:key/logout")
  async logout(@Req() req: Request) {
    await prisma.vendorSession.deleteMany({ where: { digest: sessionKey(req) } });
    return { ok: true };
  }
  /** The open list with this supplier's own offers. Closed → { open: false } (the page says "buying closed"). */
  @Get("supplier/:key")
  async board(@Req() req: Request, @Param("key") key: string) {
    live(key);
    const { vendor, vendorId } = await vendorSession(req);
    const list = await currentList(prisma);
    if (!list || list.state !== "OPEN") return { open: false, vendorName: vendor.name };
    const items = await prisma.procurementItem.findMany({
      where: { procurementId: list.id, requiredQuantity: { gt: 0 } },
      select: {
        id: true,
        snapshotName: true,
        snapshotSku: true,
        unit: true,
        requiredQuantity: true,
        remaining: true,
        currentRate: true,
        mrp: true,
        product: { select: { mrp: true, brand: { select: { name: true } } } },
        offers: { select: { vendorId: true, quantity: true, rate: true, allocated: true, extra: true } },
        forecasts: { where: { vendorId }, select: { quantity: true, rate: true, status: true, acceptedQuantity: true } },
      },
      orderBy: { snapshotName: "asc" },
    });
    return {
      open: true,
      vendorName: vendor.name,
      expiresAt: list.expiresAt,
      items: items.map(({ product, offers: all, forecasts, currentRate, remaining, mrp, ...item }) => {
        const offers = all.filter((o) => !o.extra); // forecast extras are not part of the race
        const mine = offers.find((o) => o.vendorId === vendorId);
        const lowest = offers.length ? Math.min(...offers.map((o) => Number(o.rate))) : null;
        const f = forecasts[0];
        return {
          ...item,
          mrp: mrp ?? product?.mrp ?? null,
          forecast: f ? { quantity: f.quantity, rate: Number(f.rate), status: f.status, acceptedQuantity: f.acceptedQuantity } : null,
          company: product?.brand?.name ?? null,
          maxRate: Number(currentRate),
          lowestRate: lowest,
          offers: offers.length,
          covered: item.requiredQuantity - (remaining ?? item.requiredQuantity),
          mine: mine ? { quantity: mine.quantity, rate: Number(mine.rate), allocated: mine.allocated } : null,
        };
      }),
    };
  }
  /**
   * "I can give N boxes at ৳R". One offer per supplier per product: sending again changes it,
   * quantity 0 takes it back. The boxes are split cheapest rate first (see lib/buying.ts).
   */
  @Post("supplier/:key/offer")
  async offer(
    @Req() req: Request,
    @Param("key") key: string,
    @Body() body: { itemId: string; quantity: number; rate: string; requestId: string },
  ) {
    live(key);
    const session = await vendorSession(req);
    const { quantity, itemId, requestId } = body;
    if (typeof itemId !== "string" || !Number.isSafeInteger(quantity) || quantity < 0 || !/^[\da-f-]{36}$/i.test(requestId))
      throw new BadRequestException("Invalid quantity or request.");
    const rate = quantity === 0 ? null : money(body.rate);
    const result = await prisma.$transaction(async (tx) => {
      const item = await tx.procurementItem.findUnique({ where: { id: itemId } });
      if (!item) throw new NotFoundException();
      // offers, the end time and admin changes on one list wait for each other
      await tx.$queryRaw`SELECT id FROM "Procurement" WHERE id=${item.procurementId} FOR UPDATE`;
      const active = await tx.vendorSession.findFirst({
        where: { digest: session.digest, expiresAt: { gt: new Date() }, vendor: { bidEmail: { not: null } } },
      });
      if (!active) throw new UnauthorizedException();
      const mine = await tx.supplierOffer.findFirst({
        where: { itemId, vendorId: session.vendorId, extra: false },
        include: { entries: { select: { id: true } } },
      });
      // the same request sent twice (bad network) is answered once
      if (mine && mine.requestId === requestId) return { receipt: mine.id, allocated: mine.allocated };
      await closeExpired(tx);
      const list = await tx.procurement.findUniqueOrThrow({ where: { id: item.procurementId }, select: { state: true } });
      if (list.state !== "OPEN") throw new GoneException("Buying is closed now.");
      if (rate && (!item.currentRate || rate.gt(item.currentRate)))
        throw new ConflictException(`The most we pay for this is ৳${Number(item.currentRate).toFixed(2)}.`);
      if (quantity > item.requiredQuantity)
        throw new ConflictException(`We need only ${item.requiredQuantity} ${item.unit}.`);
      if (mine?.entries.length) throw new ConflictException("Goods for this offer were already received: it can't be changed.");
      let receipt: string | null = null;
      if (quantity === 0) {
        if (mine) await tx.supplierOffer.delete({ where: { id: mine.id } });
      } else if (mine) {
        const same = mine.rate.eq(rate!) && mine.quantity === quantity;
        await tx.supplierOffer.update({
          where: { id: mine.id },
          // a changed offer joins the queue again at its new time (earlier offer wins on the same rate)
          data: { quantity, rate: rate!, requestId, ...(same ? {} : { createdAt: new Date() }) },
        });
        receipt = mine.id;
      } else {
        const created = await tx.supplierOffer.create({
          data: { itemId, requestId, quantity, rate: rate!, vendorId: session.vendorId, vendorName: session.vendor.name },
        });
        receipt = created.id;
      }
      await allocateItem(tx, itemId);
      const after = receipt ? await tx.supplierOffer.findUnique({ where: { id: receipt }, select: { allocated: true } }) : null;
      return { receipt, allocated: after?.allocated ?? 0 };
    });
    // every open page sees the new split (live updates)
    await buyingChanged("offer");
    return result;
  }
}
