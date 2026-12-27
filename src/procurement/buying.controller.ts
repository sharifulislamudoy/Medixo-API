// src/procurement/buying.controller.ts
// Admin > Buying: one buying list at a time, one fixed supplier link (/supplier).
//
//   A list buys for one delivery: a day + Morning, Evening or both (lib/delivery-slot.ts).
//   Start buying  → pending orders of that delivery are processed (duplicate check, merge per shop, offers),
//                   then the list is built: every product we are short of.
//   Check the list → buy qty, max rate, MRP, sell price can be changed.
//   Open          → suppliers see it on /supplier until the end time (closes by itself), or Close now.
//   Add new orders → orders that came in later are processed and added to the same list.
//   Closed lists are kept forever: Buying history (who supplied what, at what rate, what did not come).
import {
  BadRequestException,
  Body,
  ConflictException,
  Controller,
  ForbiddenException,
  Get,
  NotFoundException,
  Param,
  Post,
  Query,
  Req,
} from "@nestjs/common";
import type { Request } from "express";
import { randomBytes } from "node:crypto";
import { Prisma } from "@prisma/client";
import { prisma } from "../lib/prisma";
import { authenticate } from "../transport";
import { checkRate, needsByProduct, type RateWarning } from "../lib/procurement-math";
import { keptQty, toPaisa } from "../lib/invoice";
import { dhakaDayKey } from "../lib/dhaka-time";
import { allocateItem, closeExpired, currentList } from "../lib/buying";
import { findDuplicateGroups } from "../lib/order-checks";
import { processPendingOrders } from "../routes/admin/process-orders-by-time/handlers";
import { PriceInputError, readPriceInput, setProductPrices } from "../lib/price-set";
import { buyingChanged } from "../lib/realtime";
import { readDay, readRun, runWhere, type DeliveryRun } from "../lib/delivery-slot";

/** After a change is saved: open admin and supplier pages reload (live updates). */
async function changed<T>(reason: string, value: T) {
  await buyingChanged(reason);
  return value;
}

type Tx = Prisma.TransactionClient;

async function admin(req: Request) {
  const user = await authenticate(req);
  if (user.role !== "ADMIN") throw new ForbiddenException();
  return user.id as string;
}

function rateOf(input: unknown, label = "Max rate") {
  const value = String(input ?? "");
  if (!/^\d{1,10}(\.\d{1,2})?$/.test(value)) throw new BadRequestException(`${label}: use a positive amount with up to two decimals.`);
  const d = new Prisma.Decimal(value);
  if (d.lte(0)) throw new BadRequestException(`${label} must be more than 0.`);
  return d;
}
function whole(n: unknown, label: string) {
  if (!Number.isSafeInteger(n) || (n as number) < 0 || (n as number) > 1_000_000) throw new BadRequestException(`${label}: whole number, 0 or more.`);
  return n as number;
}
function future(input: unknown) {
  const d = new Date(String(input ?? ""));
  if (!Number.isFinite(d.getTime()) || d.getTime() < Date.now() + 60_000) throw new BadRequestException("Choose an end time at least 1 minute from now.");
  if (d.getTime() > Date.now() + 14 * 86400_000) throw new BadRequestException("End time can be at most 14 days away.");
  return d;
}
const lock = (tx: Tx) => tx.$queryRaw`SELECT 1 FROM pg_advisory_xact_lock(hashtext('medixo-buying'))`;

/** Boxes earlier (closed) lists gave to suppliers that have not arrived yet and are not marked "not coming". */
async function stillComing(tx: Tx) {
  const rows = await tx.$queryRaw<{ productId: string; qty: bigint }[]>`
    SELECT i."productId", SUM(GREATEST(0, o."allocated" - o."shortQuantity" - COALESCE(r.q, 0)))::bigint AS qty
    FROM "SupplierOffer" o
    JOIN "ProcurementItem" i ON i.id = o."itemId"
    JOIN "Procurement" p ON p.id = i."procurementId"
    LEFT JOIN (SELECT "offerId", SUM(quantity) AS q FROM "SupplierEntry" WHERE "exchangeId" IS NULL GROUP BY "offerId") r ON r."offerId" = o.id
    WHERE p.state = 'CLOSED'
    GROUP BY i."productId"`;
  return new Map(rows.filter((r) => Number(r.qty) > 0).map((r) => [r.productId, Number(r.qty)]));
}

/** Last rate we actually bought each product at (newest goods received from a supplier list). */
async function lastRates(tx: Tx, productIds: string[]) {
  if (!productIds.length) return new Map<string, number>();
  const rows = await tx.$queryRaw<{ productId: string; rate: Prisma.Decimal }[]>`
    SELECT DISTINCT ON (i."productId") i."productId", o.rate
    FROM "SupplierEntry" e
    JOIN "SupplierOffer" o ON o.id = e."offerId"
    JOIN "ProcurementItem" i ON i.id = o."itemId"
    WHERE e."exchangeId" IS NULL AND e.quantity > 0 AND i."productId" IN (${Prisma.join(productIds)})
    ORDER BY i."productId", e."createdAt" DESC`;
  return new Map(rows.map((r) => [r.productId, Number(r.rate)]));
}

/**
 * Boxes per product in open orders of OTHER deliveries that no buying list has counted yet. Stock went down when
 * they were ordered, but this list does not buy for them: a later list will.
 */
async function waitingForLater(tx: Tx, orderIds: string[]) {
  const items = await tx.orderItem.findMany({
    where: { order: { status: { in: ["PENDING", "PROCESSING"] }, buyingListedAt: null, id: { notIn: orderIds } } },
    select: boxFields,
  });
  return boxesByProduct(items);
}

/**
 * What we must buy now for one delivery, per product: boxes short in stock (stock already went down when the orders
 * were placed, so −4 means 4 boxes missing) minus boxes still coming from earlier lists,
 * minus boxes only later deliveries wait for.
 * This is how leftovers join the next list: Seclo 1 not bought + 3 newly ordered = stock −4 → buy 4.
 */
async function needs(tx: Tx, run: DeliveryRun) {
  const orders = await tx.order.findMany({
    where: { status: "PROCESSING", ...runWhere(run) },
    include: { items: { include: { product: { select: { costPrice: true } } } } },
  });
  const ordered = needsByProduct(orders, (pid) => orders.flatMap((o) => o.items).find((l) => l.productId === pid)?.product.costPrice ?? null);
  const short = await tx.stock.findMany({
    where: { quantity: { lt: 0 } },
    select: { quantity: true, product: { select: { id: true, name: true, sku: true, mrp: true, costPrice: true, sellPrice: true } } },
  });
  const coming = await stillComing(tx);
  const later = await waitingForLater(tx, orders.map((o) => o.id));
  const last = await lastRates(tx, short.map((s) => s.product.id));
  const lines = new Map<string, {
    product: (typeof short)[number]["product"];
    stock: number; coming: number; need: number; orderQuantity: number;
    breakEvenPrice: number | null; expectedCost: number | null; lastRate: number | null;
  }>();
  for (const s of short) {
    const c = coming.get(s.product.id) ?? 0;
    const need = Math.max(0, -s.quantity - c - (later.get(s.product.id) ?? 0));
    const o = ordered.get(s.product.id);
    lines.set(s.product.id, {
      product: s.product,
      stock: s.quantity,
      coming: c,
      need,
      orderQuantity: o?.orderQuantity ?? 0,
      breakEvenPrice: o?.breakEvenPrice ?? null,
      expectedCost: o?.expectedCost ?? null,
      lastRate: last.get(s.product.id) ?? null,
    });
  }
  return { lines, orderIds: orders.map((o) => o.id) };
}

/** Opening max rate: the last rate we bought at, else today's cost. Never 0 (a supplier can't offer under ৳0.01). */
function openingRate(l: { lastRate: number | null; product: { costPrice: number } }) {
  const r = l.lastRate ?? l.product.costPrice;
  return r > 0 ? Math.round(r * 100) / 100 : 0.01;
}

function lineData(productId: string, l: Awaited<ReturnType<typeof needs>>["lines"] extends Map<string, infer V> ? V : never) {
  const rate = openingRate(l);
  return {
    productId,
    snapshotName: l.product.name,
    snapshotSku: l.product.sku,
    orderQuantity: l.orderQuantity,
    requiredQuantity: l.need,
    remaining: l.need,
    unit: "box",
    costPrice: rate,
    currentRate: new Prisma.Decimal(rate.toFixed(2)),
    mrp: l.product.mrp,
    sellPrice: l.product.sellPrice,
    breakEvenPrice: l.breakEvenPrice,
    expectedCost: l.expectedCost,
    bidding: true,
  };
}

const boxFields = { productId: true, quantity: true, price: true, extraDiscountPercent: true, shortQuantity: true, missingQuantity: true, returnedQuantity: true, faultReturnQuantity: true } as const;
/** Kept boxes per product */
function boxesByProduct(items: (Parameters<typeof keptQty>[0] & { productId: string })[]) {
  const m = new Map<string, number>();
  for (const i of items) m.set(i.productId, (m.get(i.productId) ?? 0) + keptQty(i));
  return m;
}

/** Orders of the list's delivery that are not on it yet: pending, or processed since it was started */
function notListedWhere(list: { sourceOrderIds: string[] }, run: DeliveryRun, cutoff: Date): Prisma.OrderWhereInput {
  return { buyingListedAt: null, id: { notIn: list.sourceOrderIds }, status: { in: ["PENDING", "PROCESSING"] }, orderDate: { lte: cutoff }, ...runWhere(run) };
}
const runOf = (l: { deliverySlot: DeliveryRun["slot"]; deliveryDay: Date | null }): DeliveryRun => ({ slot: l.deliverySlot, day: l.deliveryDay });
const markListed = (tx: Tx, orderIds: string[], at: Date) =>
  tx.order.updateMany({ where: { id: { in: orderIds }, buyingListedAt: null }, data: { buyingListedAt: at } });

async function duplicateCheck(cutoff: Date, run: DeliveryRun) {
  const review = await findDuplicateGroups(prisma, cutoff, run);
  if (review.length)
    throw new ConflictException({
      message: "Some shops may have ordered the same thing twice. Check them first.",
      review,
      cutoff: cutoff.toISOString(),
    });
}

const listSelect = {
  id: true,
  prNumber: true,
  state: true,
  deliverySlot: true,
  deliveryDay: true,
  createdAt: true,
  opensAt: true,
  expiresAt: true,
  closedAt: true,
  items: {
    orderBy: { snapshotName: "asc" as const },
    select: {
      id: true,
      productId: true,
      snapshotName: true,
      snapshotSku: true,
      unit: true,
      orderQuantity: true,
      requiredQuantity: true,
      remaining: true,
      costPrice: true,
      currentRate: true,
      mrp: true,
      sellPrice: true,
      breakEvenPrice: true,
      expectedCost: true,
      product: { select: { image: true, brand: { select: { name: true } }, stock: { select: { quantity: true } } } },
      offers: {
        orderBy: [{ rate: "asc" as const }, { createdAt: "asc" as const }],
        select: { id: true, vendorName: true, quantity: true, allocated: true, rate: true, createdAt: true, extra: true },
      },
      _count: { select: { forecasts: { where: { status: "PENDING" } } } },
    },
  },
};

async function listView(tx: Tx | typeof prisma, id: string) {
  const list = await tx.procurement.findUniqueOrThrow({ where: { id }, select: listSelect });
  const coming = await stillComing(tx as Tx);
  const last = await lastRates(tx as Tx, list.items.map((i) => i.productId));
  return {
    ...list,
    items: list.items.map(({ product, offers, currentRate, _count, ...i }) => ({
      ...i,
      maxRate: currentRate ? Number(currentRate) : i.costPrice,
      company: product?.brand?.name ?? null,
      image: product?.image ?? null,
      stock: product?.stock?.quantity ?? 0,
      stillComing: coming.get(i.productId) ?? 0,
      lastRate: last.get(i.productId) ?? null,
      covered: i.requiredQuantity - (i.remaining ?? i.requiredQuantity),
      bestRate: offers.find((o) => !o.extra) ? Number(offers.find((o) => !o.extra)!.rate) : null,
      pendingForecasts: _count.forecasts,
      offers: offers.map((o) => ({ ...o, rate: Number(o.rate) })),
    })),
  };
}

@Controller()
export class BuyingController {
  /**
   * How many orders wait per delivery up to a day (default today): the Morning / Evening choice on Dispatch
   * (?status=PROCESSING) and on Start buying (?status=OPEN: pending or processing, not on a buying list yet).
   */
  @Get("admin/delivery-runs")
  async runs(@Req() req: Request, @Query("status") status?: string, @Query("day") dayIn?: string) {
    await admin(req);
    const dayKey = dayIn ?? dhakaDayKey(new Date());
    const day = readDay(dayKey);
    if (!day) throw new BadRequestException("Choose a day.");
    const base: Prisma.OrderWhereInput = status === "PROCESSING" ? { status: "PROCESSING" } : { status: { in: ["PENDING", "PROCESSING"] }, buyingListedAt: null };
    const [due, noSlot, later] = await Promise.all([
      prisma.order.groupBy({ by: ["deliverySlot"], where: { ...base, deliverySlot: { not: null }, deliveryDate: { lte: day } }, _count: { _all: true } }),
      prisma.order.count({ where: { ...base, deliverySlot: null } }),
      prisma.order.findMany({ where: { ...base, deliverySlot: { not: null }, deliveryDate: { gt: day } }, select: { deliveryDate: true }, orderBy: { deliveryDate: "asc" } }),
    ]);
    const count = (s: string) => due.find((d) => d.deliverySlot === s)?._count._all ?? 0;
    return {
      day: dayKey,
      morning: count("MORNING"),
      evening: count("EVENING"),
      // ordered before slots existed: they go with whichever delivery is chosen
      noSlot,
      later: later.length,
      nextDay: later.length ? dhakaDayKey(later[0].deliveryDate) : null,
    };
  }

  /** The current list (being prepared or open), or what is waiting to start one. */
  @Get("admin/buying")
  async current(@Req() req: Request) {
    await admin(req);
    const list = await currentList(prisma);
    // with a list: its delivery's orders that are not on it yet. Without one: every pending order.
    const pendingOrders = await prisma.order.count({ where: list ? notListedWhere(list, runOf(list), new Date()) : { status: "PENDING" } });
    // previous list's length, so the timer can be prefilled with it
    const previous = await prisma.procurement.findFirst({
      where: { state: "CLOSED", opensAt: { not: null }, expiresAt: { not: null } },
      orderBy: { opensAt: "desc" },
      select: { opensAt: true, expiresAt: true },
    });
    const lastMinutes =
      previous?.opensAt && previous.expiresAt
        ? Math.max(5, Math.round((previous.expiresAt.getTime() - previous.opensAt.getTime()) / 60000))
        : null;
    const coming = await stillComing(prisma as unknown as Tx);
    return {
      list: list ? await listView(prisma, list.id) : null,
      pendingOrders,
      lastMinutes,
      stillComingBoxes: [...coming.values()].reduce((s, n) => s + n, 0),
    };
  }

  /** Start buying for one delivery {slot: MORNING | EVENING | ALL, day}: process its pending orders, then build the list. */
  @Post("admin/buying/start")
  async start(@Req() req: Request, @Body() b: { slot?: unknown; day?: unknown }) {
    await admin(req);
    const run = readRun(b);
    if (!run) throw new BadRequestException("Choose the delivery day, and Morning, Evening or both. If you do not see the choice, refresh the page.");
    const cutoff = new Date();
    await duplicateCheck(cutoff, run);
    const id = await prisma.$transaction(
      async (tx) => {
        await lock(tx);
        await closeExpired(tx);
        const existing = await tx.procurement.findFirst({ where: { state: { in: ["DRAFT", "OPEN"] } }, select: { id: true } });
        if (existing) throw new ConflictException("A buying list is already open. Close it first.");
        await processPendingOrders(tx, cutoff, run);
        const { lines, orderIds } = await needs(tx, run);
        const items = [...lines.entries()].filter(([, l]) => l.need > 0).map(([pid, l]) => lineData(pid, l));
        if (!items.length) throw new BadRequestException("Nothing to buy for this delivery: every ordered product is in stock or already coming.");
        const stamp = cutoff.toISOString().slice(0, 16).replace(/[-:T]/g, "");
        const created = await tx.procurement.create({
          data: {
            prNumber: `BUY-${stamp}-${randomBytes(2).toString("hex")}`,
            state: "DRAFT",
            status: false,
            sourceOrderIds: orderIds,
            deliverySlot: run.slot,
            deliveryDay: run.day,
            items: { create: items },
          },
          select: { id: true, createdAt: true },
        });
        await markListed(tx, orderIds, created.createdAt);
        return created.id;
      },
      { timeout: 60000 },
    );
    return changed("start", await listView(prisma, id));
  }

  /** Add orders of the list's delivery that came in after it was started (works while preparing or open). */
  @Post("admin/buying/add-orders")
  async addOrders(@Req() req: Request) {
    await admin(req);
    const cutoff = new Date();
    const open = await currentList(prisma);
    if (!open) throw new NotFoundException("No buying list is open.");
    await duplicateCheck(cutoff, runOf(open));
    const result = await prisma.$transaction(
      async (tx) => {
        await lock(tx);
        const list = await currentList(tx);
        if (!list) throw new NotFoundException("No buying list is open.");
        await tx.$queryRaw`SELECT id FROM "Procurement" WHERE id=${list.id} FOR UPDATE`;
        const run = runOf(list);
        const newOrders = await tx.order.findMany({ where: notListedWhere(list, run, cutoff), select: { id: true, items: { select: boxFields } } });
        const added = boxesByProduct(newOrders.flatMap((o) => o.items));
        await processPendingOrders(tx, cutoff, run);
        const { lines, orderIds } = await needs(tx, run);
        const items = await tx.procurementItem.findMany({ where: { procurementId: list.id }, select: { id: true, productId: true } });
        const have = new Map(items.map((i) => [i.productId, i.id]));
        let grown = 0;
        let newLines = 0;
        for (const [pid, boxes] of added) {
          const l = lines.get(pid);
          const itemId = have.get(pid);
          if (itemId) {
            // already on the list: the new boxes are added to what we buy
            if (boxes <= 0) continue;
            await tx.procurementItem.update({
              where: { id: itemId },
              data: {
                requiredQuantity: { increment: boxes },
                orderQuantity: l?.orderQuantity,
                breakEvenPrice: l?.breakEvenPrice,
                expectedCost: l?.expectedCost,
              },
            });
            await allocateItem(tx, itemId);
            grown++;
          } else if (l && l.need > 0) {
            await tx.procurementItem.create({ data: { ...lineData(pid, l), procurementId: list.id } });
            newLines++;
          }
        }
        await tx.procurement.update({
          where: { id: list.id },
          data: { sourceOrderIds: [...new Set([...list.sourceOrderIds, ...orderIds])] },
        });
        await markListed(tx, orderIds, new Date());
        return { id: list.id, orders: newOrders.length, grown, newLines };
      },
      { timeout: 60000 },
    );
    return changed("add-orders", { ...result, list: await listView(prisma, result.id) });
  }

  /** Change one line: buy qty, max rate, MRP, sell price. */
  @Post("admin/buying/items/:id")
  async edit(@Req() req: Request, @Param("id") id: string, @Body() b: Record<string, unknown>) {
    const actorId = await admin(req);
    await prisma.$transaction(async (tx) => {
      const item = await tx.procurementItem.findUnique({
        where: { id },
        select: { id: true, productId: true, currentRate: true, mrp: true, sellPrice: true, procurementId: true },
      });
      if (!item) throw new NotFoundException();
      await tx.$queryRaw`SELECT id FROM "Procurement" WHERE id=${item.procurementId} FOR UPDATE`;
      await closeExpired(tx);
      const list = await tx.procurement.findUniqueOrThrow({ where: { id: item.procurementId }, select: { state: true } });
      if (list.state === "CLOSED") throw new ConflictException("This list is closed.");
      const data: Prisma.ProcurementItemUpdateInput = {};
      if (b.requiredQuantity !== undefined) data.requiredQuantity = whole(b.requiredQuantity, "Buy qty");
      if (b.maxRate !== undefined) {
        const r = rateOf(b.maxRate);
        // While suppliers are offering, the max rate may only go up (a lower max would break offers already made)
        if (list.state === "OPEN" && item.currentRate && r.lt(item.currentRate))
          throw new ConflictException("While the list is open the max rate can only be raised.");
        data.currentRate = r;
        data.costPrice = r.toNumber();
      }
      if (b.mrp !== undefined || b.sellPrice !== undefined) {
        let p;
        try {
          p = readPriceInput({ mrp: b.mrp, sellPrice: b.sellPrice });
        } catch (e) {
          throw new BadRequestException((e as Error).message);
        }
        const mrp = p.mrp ?? item.mrp ?? 0;
        const sell = p.sellPrice ?? item.sellPrice ?? 0;
        if (mrp > 0 && toPaisa(sell) > toPaisa(mrp)) throw new BadRequestException(`Sell price cannot be above MRP ৳${mrp.toFixed(2)}.`);
        if (p.mrp !== undefined) data.mrp = p.mrp;
        if (p.sellPrice !== undefined) data.sellPrice = p.sellPrice;
        // While open the new price goes to the shop at once; while preparing, when the list opens
        if (list.state === "OPEN") {
          try {
            await setProductPrices(tx, item.productId, { mrp: p.mrp, costPrice: undefined, sellPrice: p.sellPrice }, actorId);
          } catch (e) {
            if (e instanceof PriceInputError) throw new BadRequestException(e.message);
            throw e;
          }
        }
      }
      await tx.procurementItem.update({ where: { id }, data });
      await allocateItem(tx, id);
    });
    const list = await prisma.procurementItem.findUniqueOrThrow({ where: { id }, select: { procurementId: true } });
    return changed("edit", await listView(prisma, list.procurementId));
  }

  /** Open for suppliers until the end time. Rates above break-even / MRP need a second "yes". */
  @Post("admin/buying/open")
  async open(@Req() req: Request, @Body() b: { endsAt: string; confirmWarnings?: boolean }) {
    const actorId = await admin(req);
    const endsAt = future(b.endsAt);
    const id = await prisma.$transaction(async (tx) => {
      await lock(tx);
      const list = await currentList(tx);
      if (!list) throw new NotFoundException("Start a buying list first.");
      if (list.state !== "DRAFT") throw new ConflictException("This list is already open.");
      const items = await tx.procurementItem.findMany({ where: { procurementId: list.id } });
      const buying = items.filter((i) => i.requiredQuantity > 0);
      if (!buying.length) throw new BadRequestException("Every buy qty is 0: nothing to open.");
      const warnings: RateWarning[] = [];
      for (const i of buying)
        warnings.push(
          ...checkRate({
            productId: i.productId,
            name: i.snapshotName ?? "",
            rate: Number(i.currentRate ?? i.costPrice),
            mrp: i.mrp ?? 0,
            breakEvenPrice: i.breakEvenPrice,
          }),
        );
      if (warnings.length && b.confirmWarnings !== true)
        throw new ConflictException({ message: "Check these max rates before opening.", warnings });
      // MRP / sell price changed on the list → saved on the product now (price history keeps the old one)
      for (const i of buying) {
        try {
          await setProductPrices(tx, i.productId, { mrp: i.mrp ?? undefined, costPrice: undefined, sellPrice: i.sellPrice ?? undefined }, actorId);
        } catch (e) {
          if (e instanceof PriceInputError) throw new BadRequestException(`${i.snapshotName}: ${e.message}`);
          throw e;
        }
      }
      await tx.procurement.update({
        where: { id: list.id },
        data: { state: "OPEN", status: true, opensAt: new Date(), expiresAt: endsAt },
      });
      return list.id;
    });
    return changed("open", await listView(prisma, id));
  }

  /** Change the end time while open. */
  @Post("admin/buying/extend")
  async extend(@Req() req: Request, @Body() b: { endsAt: string }) {
    await admin(req);
    const endsAt = future(b.endsAt);
    const id = await prisma.$transaction(async (tx) => {
      await lock(tx);
      const list = await currentList(tx);
      if (!list || list.state !== "OPEN") throw new ConflictException("No open list.");
      await tx.procurement.update({ where: { id: list.id }, data: { expiresAt: endsAt } });
      return list.id;
    });
    return changed("extend", await listView(prisma, id));
  }

  /** Close now (before the end time). */
  @Post("admin/buying/close")
  async close(@Req() req: Request) {
    await admin(req);
    const r = await prisma.$transaction(async (tx) => {
      await lock(tx);
      const list = await currentList(tx);
      if (!list || list.state !== "OPEN") throw new ConflictException("No open list.");
      await tx.$queryRaw`SELECT id FROM "Procurement" WHERE id=${list.id} FOR UPDATE`;
      const now = new Date();
      await tx.procurement.update({ where: { id: list.id }, data: { state: "CLOSED", status: false, closedAt: now, expiresAt: now } });
      return { id: list.id };
    });
    return changed("close", r);
  }

  /** Throw away a list that was never opened (orders stay processed). */
  @Post("admin/buying/discard")
  async discard(@Req() req: Request) {
    await admin(req);
    const r = await prisma.$transaction(async (tx) => {
      await lock(tx);
      const list = await currentList(tx);
      if (!list || list.state !== "DRAFT") throw new ConflictException("Only a list that was not opened can be discarded.");
      // its orders are free for the next list again (an order an earlier list counted keeps its older time)
      await tx.order.updateMany({ where: { status: { in: ["PENDING", "PROCESSING"] }, buyingListedAt: { gte: list.createdAt } }, data: { buyingListedAt: null } });
      await tx.procurement.delete({ where: { id: list.id } });
      return { ok: true };
    });
    return changed("discard", r);
  }

  /** The supplier will not bring the rest: stop waiting (recorded as short in history). */
  @Post("admin/supplier-offers/:id/not-coming")
  async notComing(@Req() req: Request, @Param("id") id: string) {
    await admin(req);
    return prisma.$transaction(async (tx) => {
      const offer = await tx.supplierOffer.findUnique({ where: { id }, select: { allocated: true, item: { select: { procurementId: true } } } });
      if (!offer) throw new NotFoundException();
      await tx.$queryRaw`SELECT id FROM "Procurement" WHERE id=${offer.item.procurementId} FOR UPDATE`;
      await closeExpired(tx);
      const list = await tx.procurement.findUniqueOrThrow({ where: { id: offer.item.procurementId }, select: { state: true } });
      if (list.state !== "CLOSED") throw new ConflictException("Close the list first.");
      const got = await tx.supplierEntry.aggregate({ where: { offerId: id, exchangeId: null }, _sum: { quantity: true } });
      const short = Math.max(0, offer.allocated - (got._sum.quantity ?? 0));
      await tx.supplierOffer.update({ where: { id }, data: { shortQuantity: short } });
      return { shortQuantity: short };
    });
  }

  /** Buying history: every list, newest first, with what was bought, received and short. */
  @Get("admin/buying/history")
  async history(@Req() req: Request, @Query("from") from?: string, @Query("to") to?: string) {
    await admin(req);
    await closeExpired(prisma);
    const range: Prisma.DateTimeFilter = {};
    if (from && !Number.isNaN(new Date(from).getTime())) range.gte = new Date(from);
    if (to && !Number.isNaN(new Date(to).getTime())) range.lt = new Date(to);
    const lists = await prisma.procurement.findMany({
      where: { createdAt: range },
      orderBy: { createdAt: "desc" },
      take: 300,
      select: {
        id: true,
        prNumber: true,
        state: true,
        deliverySlot: true,
        deliveryDay: true,
        createdAt: true,
        opensAt: true,
        closedAt: true,
        expiresAt: true,
        items: {
          select: {
            requiredQuantity: true,
            offers: {
              select: {
                vendorId: true,
                allocated: true,
                shortQuantity: true,
                rate: true,
                entries: { select: { quantity: true, exchangeId: true } },
                exchanges: { select: { status: true } },
              },
            },
          },
        },
      },
    });
    return lists.map((l) => {
      let products = 0, needed = 0, bought = 0, boughtPaisa = 0, received = 0, receivedPaisa = 0, short = 0, coming = 0, openExchanges = 0;
      const vendors = new Set<string>();
      for (const i of l.items) {
        if (i.requiredQuantity > 0) products++;
        needed += i.requiredQuantity;
        for (const o of i.offers) {
          if (o.allocated <= 0) continue;
          vendors.add(o.vendorId);
          const got = o.entries.filter((e) => !e.exchangeId).reduce((s, e) => s + (e.quantity ?? 0), 0);
          const p = toPaisa(Number(o.rate));
          bought += o.allocated;
          boughtPaisa += p * o.allocated;
          received += got;
          receivedPaisa += p * got;
          short += o.shortQuantity;
          coming += Math.max(0, o.allocated - o.shortQuantity - got);
          openExchanges += o.exchanges.filter((x) => x.status === "OPEN").length;
        }
      }
      return {
        id: l.id,
        prNumber: l.prNumber,
        state: l.state,
        deliverySlot: l.deliverySlot,
        deliveryDay: l.deliveryDay,
        createdAt: l.createdAt,
        opensAt: l.opensAt,
        closedAt: l.closedAt ?? (l.state === "CLOSED" ? l.expiresAt : null),
        products,
        suppliers: vendors.size,
        needed,
        bought,
        notCovered: Math.max(0, needed - bought),
        boughtValue: boughtPaisa / 100,
        received,
        receivedValue: receivedPaisa / 100,
        short,
        coming,
        openExchanges,
      };
    });
  }
}
