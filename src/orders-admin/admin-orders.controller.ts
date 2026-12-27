// src/orders-admin/admin-orders.controller.ts
//
// 1) An admin places an order for a shop (the shop phoned / could not order itself)
//      GET  admin/orders/customer-search?q=      pick the shop
//      POST admin/orders/create {userId, items, deliveryDay, deliverySlot}  → goes straight to PROCESSING (joins the shop's processing
//                                                 invoice of that delivery like any order), marked "placed by admin"
//
// 2) A product's sell price changed while open orders (pending, processing, shipped) still have the old price
//      GET  admin/orders/price-drift?productIds=a,b   the lines with an old price (all products when empty)
//      POST admin/orders/price-drift/apply {itemIds}  those lines take the product's current price (and cost)
//      POST admin/orders/price-drift/keep  {itemIds}  keep the old price: not asked again for this price
//    MRP is read from the product itself, so an MRP change shows on invoices by itself.
import { BadRequestException, Body, Controller, ForbiddenException, Get, NotFoundException, Post, Query, Req } from "@nestjs/common";
import type { Request } from "express";
import { prisma } from "../lib/prisma";
import { authenticate } from "../transport";
import { calcInvoicePaisa, cleanMoney, NO_OFFER, recalcOrder, roundTakaPaisa, toPaisa, toTaka } from "../lib/invoice";
import { customerLabel, moveStock } from "../lib/stock";
import { applyProcessingOffer, getAppSettings } from "../lib/offers";
import { mergeProcessingOrders } from "../routes/admin/process-orders-by-time/handlers";
import { normalizeBdPhone, phoneSearch } from "../lib/phone";
import { alertNewOrder } from "../lib/telegram";
import { readDay, readSlot, splitByDelivery } from "../lib/delivery-slot";
import { dhakaDayStart } from "../lib/dhaka-time";

const OPEN = ["PENDING", "PROCESSING", "SHIPPED"] as const;

async function admin(req: Request) {
  const u = await authenticate(req);
  if (u.role !== "ADMIN") throw new ForbiddenException();
  return u.id;
}

@Controller("admin/orders")
export class AdminOrdersController {
  @Get("customer-search")
  async customers(@Req() req: Request, @Query("q") qIn?: string) {
    await admin(req);
    const q = (qIn ?? "").trim();
    if (q.length < 2) return [];
    const ph = phoneSearch(q);
    return prisma.user.findMany({
      where: {
        role: "SHOP_OWNER",
        status: "APPROVED",
        OR: [
          { shopName: { contains: q, mode: "insensitive" } },
          { name: { contains: q, mode: "insensitive" } },
          { phone: { contains: ph ?? q } },
        ],
      },
      select: { id: true, name: true, shopName: true, phone: true, address: true, deliveryCode: { select: { code: true } } },
      take: 10,
      orderBy: { shopName: "asc" },
    });
  }

  @Post("create")
  async create(@Req() req: Request, @Body() b: { userId?: unknown; items?: unknown; deliveryDay?: unknown; deliverySlot?: unknown }) {
    const adminId = await admin(req);
    // an admin may choose any slot from today on; a page opened before slots existed sends neither
    const slot = readSlot(b?.deliverySlot);
    const day = readDay(b?.deliveryDay);
    if ((b?.deliverySlot !== undefined || b?.deliveryDay !== undefined) && (!slot || !day || day < dhakaDayStart()))
      throw new BadRequestException("Choose a delivery date from today on, and Morning or Evening.");
    const raw = Array.isArray(b?.items) ? b.items : [];
    const items = raw.filter(
      (i): i is { id: string; quantity: number } => !!i && typeof i.id === "string" && Number.isSafeInteger(i.quantity) && i.quantity > 0,
    );
    if (typeof b?.userId !== "string") throw new BadRequestException("Choose the shop.");
    if (!items.length || items.length !== raw.length) throw new BadRequestException("Add at least one product with a quantity.");
    if (new Set(items.map((i) => i.id)).size !== items.length) throw new BadRequestException("A product is in the list twice.");

    const user = await prisma.user.findUnique({
      where: { id: b.userId },
      select: { id: true, role: true, status: true, name: true, shopName: true, address: true, phone: true, deliveryCodeId: true, area: { select: { deliveryCodeId: true } } },
    });
    if (!user || user.role !== "SHOP_OWNER") throw new NotFoundException("Shop not found.");
    if (user.status !== "APPROVED") throw new BadRequestException("This shop is not approved yet.");

    const products = await prisma.product.findMany({ where: { id: { in: items.map((i) => i.id) } } });
    const byId = new Map(products.map((p) => [p.id, p]));
    const lines = items.map((i) => {
      const p = byId.get(i.id);
      if (!p) throw new BadRequestException("A product was not found.");
      if (!p.status || !(p.sellPrice > 0)) throw new BadRequestException(`${p.name} cannot be sold now (no price or switched off).`);
      return { productId: p.id, quantity: i.quantity, price: cleanMoney(p.sellPrice), costPrice: cleanMoney(p.costPrice) };
    });
    const billed = toTaka(
      calcInvoicePaisa(lines.map((l) => ({ ...l, shortQuantity: 0, missingQuantity: 0, returnedQuantity: 0, faultReturnQuantity: 0, extraDiscountPercent: 0 })), NO_OFFER).billed,
    );
    const settings = await getAppSettings(prisma);
    const now = new Date();

    const result = await prisma.$transaction(
      async (tx) => {
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(684001)`;
        const [row] = await tx.$queryRaw<Array<{ next: bigint }>>`
          SELECT COALESCE(MAX("invoiceNo"::bigint), 0) + 1 AS next FROM "Order" WHERE "invoiceNo" ~ '^[0-9]+$'`;
        const invoiceNo = String(row.next).padStart(4, "0");
        const order = await tx.order.create({
          data: {
            invoiceNo,
            status: "PROCESSING",
            createdById: adminId,
            // the admin entered it: no duplicate question for it
            duplicateReviewed: true,
            customerName: user.name,
            customerShopName: user.shopName,
            customerAddress: user.address,
            customerPhone: normalizeBdPhone(user.phone) ?? user.phone,
            deliveryDate: day ?? now,
            deliverySlot: slot,
            lastOrderedAt: now,
            totalAmount: toTaka(roundTakaPaisa(toPaisa(billed))),
            originalTotal: billed,
            userId: user.id,
            deliveryCodeId: user.deliveryCodeId ?? user.area?.deliveryCodeId ?? null,
            items: { create: lines },
          },
        });
        for (const l of lines)
          await moveStock(tx, { productId: l.productId, change: -l.quantity, type: "SELL", reference: invoiceNo, party: customerLabel(order) });

        // joins the shop's processing invoice (the newest order keeps its number: this one)
        const processing = await tx.order.findMany({
          where: { status: "PROCESSING", userId: user.id },
          include: { items: { include: { product: { select: { id: true, name: true } } } } },
        });
        const { placedAt } = await mergeProcessingOrders(tx, processing);
        // the orders of the same delivery: the only ones this order can have joined
        const joined = splitByDelivery(processing).find((g) => g.some((o) => o.id === order.id)) ?? [];
        const target = await tx.order.findFirst({ where: { status: "PROCESSING", id: { in: joined.map((o) => o.id) } }, orderBy: { lastOrderedAt: { sort: "desc", nulls: "last" } }, include: { items: true } });
        if (target) {
          await applyProcessingOffer(tx, { ...target, placedAt: placedAt.get(target.id) }, settings);
          await recalcOrder(tx, target.id);
        }
        return { orderId: target?.id ?? order.id, invoiceNo: target?.invoiceNo ?? invoiceNo, merged: joined.length > 1 };
      },
      { timeout: 30000 },
    );
    await alertNewOrder({ orderId: result.orderId, lines, byAdmin: true, merged: result.merged });
    return result;
  }

  @Get("price-drift")
  async drift(@Req() req: Request, @Query("productIds") ids?: string) {
    await admin(req);
    const productIds = (ids ?? "").split(",").map((s) => s.trim()).filter(Boolean);
    const rows = await prisma.orderItem.findMany({
      where: { order: { status: { in: [...OPEN] } }, ...(productIds.length ? { productId: { in: productIds } } : {}) },
      select: {
        id: true,
        quantity: true,
        price: true,
        priceKeptFor: true,
        product: { select: { id: true, name: true, sellPrice: true, mrp: true } },
        order: { select: { id: true, invoiceNo: true, status: true, customerShopName: true, customerName: true, customerPhone: true, createdAt: true } },
      },
      orderBy: { createdAt: "asc" },
    });
    const lines = rows
      .filter((r) => toPaisa(r.price) !== toPaisa(r.product.sellPrice) && (r.priceKeptFor === null || toPaisa(r.priceKeptFor) !== toPaisa(r.product.sellPrice)))
      .map((r) => ({
        itemId: r.id,
        quantity: r.quantity,
        oldPrice: r.price,
        newPrice: cleanMoney(r.product.sellPrice),
        difference: toTaka((toPaisa(r.product.sellPrice) - toPaisa(r.price)) * r.quantity),
        order: { id: r.order.id, invoiceNo: r.order.invoiceNo, status: r.order.status, shop: r.order.customerShopName || r.order.customerName, phone: r.order.customerPhone },
        product: { id: r.product.id, name: r.product.name, mrp: r.product.mrp },
      }));
    return { count: lines.length, lines };
  }

  @Post("price-drift/apply")
  async apply(@Req() req: Request, @Body() b: { itemIds?: unknown }) {
    await admin(req);
    const ids = Array.isArray(b?.itemIds) ? b.itemIds.filter((x): x is string => typeof x === "string") : [];
    if (!ids.length) throw new BadRequestException("Choose at least one line.");
    return prisma.$transaction(
      async (tx) => {
        const items = await tx.orderItem.findMany({
          where: { id: { in: ids }, order: { status: { in: [...OPEN] } } },
          select: { id: true, orderId: true, product: { select: { sellPrice: true, costPrice: true } } },
        });
        for (const it of items)
          await tx.orderItem.update({
            where: { id: it.id },
            data: { price: cleanMoney(it.product.sellPrice), costPrice: cleanMoney(it.product.costPrice), priceKeptFor: null },
          });
        const orders = [...new Set(items.map((i) => i.orderId))];
        for (const id of orders) await recalcOrder(tx, id);
        return { updated: items.length, orders: orders.length };
      },
      { timeout: 60000 },
    );
  }

  @Post("price-drift/keep")
  async keep(@Req() req: Request, @Body() b: { itemIds?: unknown }) {
    await admin(req);
    const ids = Array.isArray(b?.itemIds) ? b.itemIds.filter((x): x is string => typeof x === "string") : [];
    if (!ids.length) throw new BadRequestException("Choose at least one line.");
    const items = await prisma.orderItem.findMany({ where: { id: { in: ids } }, select: { id: true, product: { select: { sellPrice: true } } } });
    for (const it of items) await prisma.orderItem.update({ where: { id: it.id }, data: { priceKeptFor: cleanMoney(it.product.sellPrice) } });
    return { kept: items.length };
  }
}
