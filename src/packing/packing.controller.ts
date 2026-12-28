// src/packing/packing.controller.ts — packing list: the total boxes of every product, per delivery code
//   GET admin/packing-list?stage=PROCESSING&slot=MORNING&day=2026-12-29
// The packers collect all the boxes of one code at once from this list, then divide them by invoice.
//   stage PROCESSING  the orders the next dispatch of that delivery takes (same rule: runWhere)
//   stage SHIPPED     the orders dispatched on that day and not delivered yet (packing after dispatch)
//   slot              MORNING | EVENING | ALL
// Boxes are counted exactly as on the printed invoice (keptQty), so the list and the invoices always agree.
import { BadRequestException, Controller, ForbiddenException, Get, Query, Req } from "@nestjs/common";
import type { Request } from "express";
import type { Prisma } from "@prisma/client";
import { prisma } from "../lib/prisma";
import { authenticate } from "../transport";
import { keptQty } from "../lib/invoice";
import { readRun, runWhere } from "../lib/delivery-slot";
import { dhakaDayKey, dhakaDayStart } from "../lib/dhaka-time";

type Product = { id: string; name: string; company: string | null; boxes: number; invoices: number };
type Invoice = { id: string; invoiceNo: string; shop: string; boxes: number };

@Controller("admin/packing-list")
export class PackingController {
  @Get()
  async list(@Req() req: Request, @Query("stage") stage?: string, @Query("slot") slot?: string, @Query("day") day?: string) {
    const u = await authenticate(req);
    if (u.role !== "ADMIN") throw new ForbiddenException();
    if (stage !== "PROCESSING" && stage !== "SHIPPED") throw new BadRequestException("Choose waiting or dispatched orders.");
    const run = readRun({ slot, day });
    if (!run?.day) throw new BadRequestException("Choose a day, and Morning, Evening or Both.");

    const where: Prisma.OrderWhereInput =
      stage === "PROCESSING"
        ? { status: "PROCESSING", ...runWhere(run) }
        : { status: "SHIPPED", shippedAt: { gte: dhakaDayStart(run.day), lte: run.day }, ...runWhere({ slot: run.slot, day: null }) };
    const [orders, riders, notProcessed, later] = await Promise.all([
      prisma.order.findMany({
        where,
        select: {
          id: true,
          invoiceNo: true,
          customerName: true,
          customerShopName: true,
          deliveryCode: { select: { id: true, code: true } },
          // an order without a code gets the shop's current one at dispatch
          user: { select: { deliveryCode: { select: { id: true, code: true } } } },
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
              product: { select: { name: true, brand: { select: { name: true } } } },
            },
          },
        },
        orderBy: { invoiceNo: "asc" },
      }),
      prisma.user.findMany({ where: { role: "DELIVERY_BOY", deliveryCodeId: { not: null } }, select: { name: true, deliveryCodeId: true }, orderBy: { name: "asc" } }),
      // still Pending: they have no final invoice, so they are not on the list yet
      stage === "PROCESSING" ? prisma.order.count({ where: { status: "PENDING", ...runWhere(run) } }) : 0,
      stage === "PROCESSING"
        ? prisma.order.findMany({
            where: { status: "PROCESSING", deliverySlot: run.slot ?? { not: null }, deliveryDate: { gt: run.day } },
            select: { deliveryDate: true },
            orderBy: { deliveryDate: "asc" },
          })
        : [],
    ]);

    const codes = new Map<string, { id: string | null; code: string | null; products: Map<string, Product>; invoices: Invoice[] }>();
    for (const o of orders) {
      const dc = o.deliveryCode ?? o.user.deliveryCode;
      const key = dc?.id ?? "";
      let c = codes.get(key);
      if (!c) codes.set(key, (c = { id: dc?.id ?? null, code: dc?.code ?? null, products: new Map(), invoices: [] }));
      const inThis = new Set<string>(); // a product can be on two lines of one invoice (two prices)
      let boxes = 0;
      for (const l of o.items) {
        const qty = keptQty(l);
        if (qty <= 0) continue;
        boxes += qty;
        const p = c.products.get(l.productId) ?? { id: l.productId, name: l.product.name, company: l.product.brand?.name ?? null, boxes: 0, invoices: 0 };
        p.boxes += qty;
        if (!inThis.has(l.productId)) p.invoices++;
        inThis.add(l.productId);
        c.products.set(l.productId, p);
      }
      if (boxes) c.invoices.push({ id: o.id, invoiceNo: o.invoiceNo, shop: o.customerShopName || o.customerName, boxes });
    }

    return {
      stage,
      slot: run.slot ?? "ALL",
      day: dhakaDayKey(run.day),
      printedAt: new Date(),
      notProcessed,
      later: later.length,
      nextDay: later.length ? dhakaDayKey(later[0].deliveryDate) : null,
      codes: [...codes.values()]
        .filter((c) => c.invoices.length)
        .map((c) => ({
          id: c.id,
          code: c.code,
          deliveryMen: riders.filter((r) => c.id && r.deliveryCodeId === c.id).map((r) => r.name),
          boxes: c.invoices.reduce((s, i) => s + i.boxes, 0),
          invoices: c.invoices,
          // same order as on the invoices (by name)
          products: [...c.products.values()].sort((a, b) => a.name.localeCompare(b.name)),
        }))
        // orders without a code come last
        .sort((a, b) => (a.code === null ? 1 : b.code === null ? -1 : a.code.localeCompare(b.code, undefined, { numeric: true }))),
    };
  }
}
