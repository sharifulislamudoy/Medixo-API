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
import { randomBytes, randomUUID } from "node:crypto";
import { Prisma } from "@prisma/client";
import { prisma } from "../lib/prisma";
import { authenticate } from "../transport";
import { checkRate, needsByProduct, type RateWarning } from "../lib/procurement-math";
import { keptQty, toPaisa } from "../lib/invoice";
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
function open(board: { status: boolean; expiresAt: Date | null } | null) {
  if (!board) throw new NotFoundException("Shortlist not found.");
  if (!board.status || !board.expiresAt || board.expiresAt <= new Date())
    throw new GoneException("This shortlist is closed.");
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
type InputLine = {
  productId: string;
  requiredQuantity: number;
  costPrice: number;
  mrp: number;
  sellPrice: number;
  unit: string;
};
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
  @Post("admin/procurement-boards")
  async publish(
    @Req() req: Request,
    @Body()
    body: {
      orderIds: string[];
      items: InputLine[];
      expiresAt: string;
      notes?: string;
      requestId: string;
      /** true after the admin saw the rate warnings and still wants to publish */
      confirmWarnings?: boolean;
    },
  ) {
    await admin(req);
    const expiresAt = new Date(body.expiresAt);
    if (!Number.isFinite(expiresAt.getTime()) || expiresAt <= new Date())
      throw new BadRequestException("Choose a future closing time.");
    if (
      !Array.isArray(body.items) ||
      !body.items.length ||
      !Array.isArray(body.orderIds) ||
      !body.orderIds.length ||
      !body.orderIds.every((id) => typeof id === "string") ||
      !/^[\da-f-]{36}$/i.test(body.requestId)
    )
      throw new BadRequestException("Select orders and products.");
    const orderIds = [...new Set(body.orderIds)];
    return prisma.$transaction(async (tx) => {
      const id = "board-" + body.requestId;
      await tx.$queryRaw`SELECT 1 FROM pg_advisory_xact_lock(hashtext(${id}))`;
      const existing = await tx.procurement.findUnique({
        where: { id },
        select: boardFields,
      });
      if (existing) return existing;
      const orders = await tx.order.findMany({
        where: { id: { in: orderIds } },
        include: { items: { include: { product: true } } },
      });
      if (orders.length !== orderIds.length)
        throw new BadRequestException("Some selected orders no longer exist.");
      // What these orders still need (not found / missing / returned boxes are not bought again)
      const needs = needsByProduct(orders, (pid) =>
        orders.flatMap((o) => o.items).find((l) => l.productId === pid)?.product.costPrice ?? null,
      );
      const products = new Map(orders.flatMap((o) => o.items.map((l) => [l.productId, l.product] as const)));
      const seen = new Set<string>();
      const warnings: RateWarning[] = [];
      const items = body.items.map((line) => {
        const product = products.get(line.productId);
        const need = needs.get(line.productId);
        if (
          !product ||
          !need ||
          seen.has(line.productId) ||
          !Number.isSafeInteger(line.requiredQuantity) ||
          line.requiredQuantity < 1 ||
          line.requiredQuantity > 2147483647 ||
          !["box", "piece"].includes(line.unit) ||
          ![line.mrp, line.sellPrice].every((n) => Number.isFinite(n) && n >= 0)
        )
          throw new BadRequestException("Invalid shortlist row.");
        seen.add(line.productId);
        const rate = money(line.costPrice);
        warnings.push(
          ...checkRate({
            productId: line.productId,
            name: product.name,
            rate: rate.toNumber(),
            mrp: line.mrp,
            breakEvenPrice: need.breakEvenPrice,
          }),
        );
        return {
          productId: line.productId,
          snapshotName: product.name,
          snapshotSku: product.sku,
          orderQuantity: need.orderQuantity,
          requiredQuantity: line.requiredQuantity,
          remaining: line.requiredQuantity,
          unit: line.unit,
          costPrice: rate.toNumber(),
          currentRate: rate,
          mrp: line.mrp,
          sellPrice: line.sellPrice,
          breakEvenPrice: need.breakEvenPrice,
          expectedCost: need.expectedCost,
          bidding: true,
        };
      });
      // Opening rates above break-even, above MRP or below half of MRP need a second "yes"
      if (warnings.length && body.confirmWarnings !== true)
        throw new ConflictException({ message: "Check these opening rates before publishing.", warnings });
      return tx.procurement.create({
        data: {
          id,
          prNumber: "BID-" + randomUUID(),
          publicKey: randomBytes(24).toString("hex"),
          expiresAt,
          sourceOrderIds: orderIds,
          notes: body.notes,
          items: { create: items },
        },
        select: boardFields,
      });
    });
  }
  @Get("admin/procurement-boards/:id")
  async monitor(@Req() req: Request, @Param("id") id: string) {
    await admin(req);
    return prisma.procurement.findUniqueOrThrow({
      where: { id },
      select: {
        ...boardFields,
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
              orderBy: { createdAt: "desc" },
              select: {
                id: true,
                vendorName: true,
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
  @Post("admin/procurement-boards/:id/close")
  async close(@Req() req: Request, @Param("id") id: string) {
    await admin(req);
    const result = await prisma.procurement.updateMany({
      where: { id, publicKey: { not: null } },
      data: { status: false },
    });
    if (!result.count)
      throw new NotFoundException("Published board not found.");
    return { ok: true };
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
      select: { status: true, offerPercent: true, offerMinAmount: true, bonusPercent: true, items: true },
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
  @Post("supplier/:key/send")
  async send(@Param("key") key: string, @Body() body: { email: string }) {
    open(
      await prisma.procurement.findUnique({
        where: { publicKey: key },
        select: boardFields,
      }),
    );
    return sendCode(emailAddress(body.email));
  }
  @Post("supplier/:key/verify")
  async verify(
    @Param("key") key: string,
    @Body() body: { email: string; code: string },
  ) {
    open(
      await prisma.procurement.findUnique({
        where: { publicKey: key },
        select: boardFields,
      }),
    );
    return verifyCode(emailAddress(body.email), body.code);
  }
  @Post("supplier/:key/logout")
  async logout(@Req() req: Request) {
    await prisma.vendorSession.deleteMany({
      where: { digest: sessionKey(req) },
    });
    return { ok: true };
  }
  @Get("supplier/:key")
  async board(@Req() req: Request, @Param("key") key: string) {
    const board = await prisma.procurement.findUnique({
      where: { publicKey: key },
      select: {
        ...boardFields,
        items: {
          select: {
            id: true,
            snapshotName: true,
            snapshotSku: true,
            unit: true,
            requiredQuantity: true,
            remaining: true,
            currentRate: true,
            product: { select: { brand: { select: { name: true } } } },
          },
        },
      },
    });
    open(board);
    const { vendor } = await vendorSession(req);
    return {
      vendorName: vendor.name,
      // Company (brand) is sent so suppliers can filter the list
      items: board!.items.map(({ product, ...item }) => ({ ...item, company: product?.brand?.name ?? null })),
      expiresAt: board!.expiresAt,
    };
  }
  @Post("supplier/:key/offer")
  async offer(
    @Req() req: Request,
    @Param("key") key: string,
    @Body()
    body: { itemId: string; quantity: number; rate: string; requestId: string },
  ) {
    const session = await vendorSession(req);
    const { quantity, itemId, requestId } = body;
    const rate = money(body.rate);
    if (
      typeof itemId !== "string" ||
      !Number.isSafeInteger(quantity) ||
      quantity <= 0 ||
      !/^[\da-f-]{36}$/i.test(requestId)
    )
      throw new BadRequestException("Invalid quantity or request.");
    return prisma.$transaction(async (tx) => {
      // Serialize offers and closing on the same board. Re-read price and balance under the lock.
      await tx.$queryRaw`SELECT id FROM "Procurement" WHERE "publicKey"=${key} FOR UPDATE`;
      await tx.$queryRaw`SELECT id FROM "Vendor" WHERE id=${session.vendorId} FOR SHARE`;
      const active = await tx.vendorSession.findFirst({
        where: {
          digest: session.digest,
          expiresAt: { gt: new Date() },
          vendor: { bidEmail: { not: null } },
        },
      });
      if (!active) throw new UnauthorizedException();
      const board = await tx.procurement.findUnique({
        where: { publicKey: key },
        select: boardFields,
      });
      const item = await tx.procurementItem.findFirst({
        where: { id: itemId, procurement: { publicKey: key } },
      });
      if (!item) throw new NotFoundException();
      const previous = await tx.supplierOffer.findUnique({
        where: {
          vendorId_requestId: { vendorId: session.vendorId, requestId },
        },
      });
      if (previous) {
        if (
          previous.itemId !== itemId ||
          previous.quantity !== quantity ||
          !previous.rate.eq(rate)
        )
          throw new ConflictException("Request already used.");
        return { receipt: previous.id };
      }
      open(board);
      if (
        !item.currentRate ||
        rate.gt(item.currentRate) ||
        quantity > (item.remaining ?? 0)
      )
        throw new ConflictException(
          "The rate or available quantity changed. Review the latest shortlist.",
        );
      await tx.procurementItem.update({
        where: { id: itemId },
        data: { remaining: { decrement: quantity }, currentRate: rate },
      });
      const offer = await tx.supplierOffer.create({
        data: {
          itemId,
          requestId,
          quantity,
          rate,
          vendorId: session.vendorId,
          vendorName: session.vendor.name,
        },
      });
      return { receipt: offer.id };
    });
  }
}
