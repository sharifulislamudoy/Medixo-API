// src/pricing/pricing.controller.ts
// Admin > Pricing, kept simple:
//   - two settings: minimum profit on cost, and the discount for new products
//   - "Needs attention": products the system cannot fix alone, each with one clear action
//   - one-click Fix (price → cost + minimum profit)
//   - customer "cheaper elsewhere" reports, price history
// Prices are protected automatically when the cost goes up (see src/lib/pricing.ts).
import { BadRequestException, Body, Controller, Delete, ForbiddenException, Get, NotFoundException, Param, Post, Put, Query, Req } from "@nestjs/common";
import type { Request } from "express";
import type { Prisma } from "@prisma/client";
import { prisma } from "../lib/prisma";
import { authenticate } from "../transport";
import { analyse, getSettings, type PriceAnalysis } from "../lib/pricing";
import { cleanMoney, toPaisa } from "../lib/invoice";
import { PriceInputError, readPriceInput, setProductPrices } from "../lib/price-set";
import { ATTENTION, catalogWhere, sortBy, type CatalogFilter } from "./catalog.controller";

async function admin(req: Request) {
  const user = await authenticate(req);
  if (user.role !== "ADMIN") throw new ForbiddenException();
  return user.id;
}

const DAY = 24 * 3600 * 1000;
/** customer reports are shown for this long (or until dismissed) */
const REPORT_DAYS = 30;
/** most urgent first */
const ORDER: Record<string, number> = { BELOW_MIN: 0, COST_TOO_HIGH: 1, NO_PRICE: 2, CHEAPER_ELSEWHERE: 3 };

@Controller()
export class PricingController {
  @Get("admin/pricing/settings")
  async settings(@Req() req: Request) {
    await admin(req);
    return getSettings(prisma);
  }

  /** body: { minMargin, newProductDiscount (null = new products are priced by hand) } */
  @Put("admin/pricing/settings")
  async saveSettings(@Req() req: Request, @Body() b: { minMargin?: unknown; newProductDiscount?: unknown }) {
    await admin(req);
    const min = Number(b?.minMargin);
    if (!Number.isFinite(min) || min < 0 || min > 100) throw new BadRequestException("Minimum profit must be between 0 and 100%.");
    let disc: number | null = null;
    if (b?.newProductDiscount !== null && b?.newProductDiscount !== undefined && b?.newProductDiscount !== "") {
      disc = Number(b.newProductDiscount);
      if (!Number.isFinite(disc) || disc < 0 || disc >= 100) throw new BadRequestException("Discount from MRP must be from 0 to below 100%.");
      disc = Math.round(disc * 100) / 100;
    }
    const data = { minMargin: Math.round(min * 100) / 100, newProductDiscount: disc };
    await prisma.pricingRule.upsert({ where: { id: "default" }, update: data, create: { id: "default", maxMargin: 100, ...data } });
    return getSettings(prisma);
  }

  /**
   * Products that need a decision. Kinds:
   *   BELOW_MIN         price under cost + minimum profit → Fix
   *   COST_TOO_HIGH     cost + minimum is above MRP → buy cheaper, or hide
   *   NO_PRICE          no sell price → set one (or Fix when the new-product discount is set)
   *   CHEAPER_ELSEWHERE a customer saw it cheaper → check the price, or dismiss
   */
  @Get("admin/pricing/attention")
  async attention(@Req() req: Request, @Query() qs: CatalogFilter & { sort?: string; dir?: string; kind?: string }) {
    await admin(req);
    const [settings, products, reports, noCost] = await Promise.all([
      getSettings(prisma),
      prisma.product.findMany({
        where: catalogWhere({ ...qs, price: undefined }),
        select: {
          id: true, name: true, sku: true, image: true, status: true, mrp: true, costPrice: true, sellPrice: true,
          category: true, createdAt: true,
          brand: { select: { id: true, name: true } }, generic: { select: { id: true, name: true } },
        },
      }),
      prisma.marketPrice.findMany({
        where: { source: "CUSTOMER", createdAt: { gte: new Date(Date.now() - REPORT_DAYS * DAY) } },
        orderBy: { createdAt: "desc" },
        select: { id: true, productId: true, price: true, seller: true, note: true, createdAt: true },
      }),
      prisma.product.count({ where: { costPrice: { lte: 0 } } }),
    ]);
    const byProduct = new Map<string, typeof reports>();
    for (const r of reports) byProduct.set(r.productId, [...(byProduct.get(r.productId) ?? []), r]);

    type Item = {
      kind: string;
      product: (typeof products)[number];
      analysis: PriceAnalysis;
      reports: typeof reports;
    };
    const out: Item[] = [];
    for (const p of products) {
      const a = analyse({ cost: p.costPrice, price: p.sellPrice, mrp: p.mrp }, settings);
      const rep = byProduct.get(p.id) ?? [];
      if (ATTENTION.includes(a.status)) out.push({ kind: a.status, product: p, analysis: a, reports: rep });
      // a customer report is worth a look only while our price is still above what they saw
      else if (rep.some((r) => toPaisa(r.price) < toPaisa(p.sellPrice)))
        out.push({ kind: "CHEAPER_ELSEWHERE", product: p, analysis: a, reports: rep });
    }
    const counts = out.reduce<Record<string, number>>((c, x) => ((c[x.kind] = (c[x.kind] ?? 0) + 1), c), {});
    let list = qs.kind ? out.filter((x) => x.kind === qs.kind) : out;
    if (qs.sort && qs.sort !== "urgent") sortBy(list, (x) => ({ ...x.product, analysis: x.analysis }), qs.sort, qs.dir);
    else list = list.sort((x, y) => ORDER[x.kind] - ORDER[y.kind] || x.product.name.localeCompare(y.product.name));
    const fixable = out.filter((x) => x.analysis.fixPrice != null).length;
    return { settings, counts, total: out.length, fixable, noCost, items: list.slice(0, 500) };
  }

  /**
   * One click: set each product to its fix price (cost + minimum profit, or the new-product price).
   * Worked out again here from the current numbers; products that need nothing are left alone.
   */
  @Post("admin/pricing/fix")
  async fix(@Req() req: Request, @Body() b: { productIds?: unknown }) {
    const actorId = await admin(req);
    const ids = Array.isArray(b?.productIds) ? [...new Set(b.productIds.filter((x): x is string => typeof x === "string"))] : [];
    if (!ids.length) throw new BadRequestException("Nothing selected.");
    return prisma.$transaction(
      async (tx) => {
        const settings = await getSettings(tx);
        await tx.$queryRaw`SELECT id FROM "Product" WHERE id = ANY(${ids}::text[]) FOR UPDATE`;
        const products = await tx.product.findMany({ where: { id: { in: ids } }, select: { id: true, mrp: true, costPrice: true, sellPrice: true } });
        let fixed = 0;
        for (const p of products) {
          const a = analyse({ cost: p.costPrice, price: p.sellPrice, mrp: p.mrp }, settings);
          if (a.fixPrice == null || toPaisa(a.fixPrice) === toPaisa(p.sellPrice)) continue;
          await tx.product.update({
            where: { id: p.id },
            data: {
              sellPrice: a.fixPrice,
              profitMargin: p.costPrice > 0 ? Math.round(((a.fixPrice - p.costPrice) / p.costPrice) * 10000) / 100 : 0,
            },
          });
          await tx.priceChange.create({
            data: {
              productId: p.id,
              oldPrice: cleanMoney(p.sellPrice),
              newPrice: a.fixPrice,
              cost: cleanMoney(p.costPrice),
              // LOW_MARGIN = raised to the minimum profit; AUTO = new product priced from MRP
              reason: a.status === "NO_PRICE" ? "AUTO" : "LOW_MARGIN",
              actorId,
            },
          });
          fixed++;
        }
        return { fixed, skipped: ids.length - fixed };
      },
      { timeout: 120_000, maxWait: 20_000 },
    );
  }

  /** Set MRP, cost and sell price of one product (same rules as the product edit form). */
  @Put("admin/pricing/products/:id")
  async setProductPrice(@Req() req: Request, @Param("id") id: string, @Body() b: { mrp?: number; costPrice?: number; sellPrice?: number }) {
    const actorId = await admin(req);
    try {
      const input = readPriceInput(b);
      return await prisma.$transaction((tx) => setProductPrices(tx, id, input, actorId));
    } catch (e) {
      if (e instanceof PriceInputError) throw new BadRequestException(e.message);
      throw e;
    }
  }

  /** "I checked it": removes a customer report from the list */
  @Delete("admin/pricing/reports/:id")
  async dismissReport(@Req() req: Request, @Param("id") id: string) {
    await admin(req);
    const r = await prisma.marketPrice.findUnique({ where: { id }, select: { source: true } });
    if (!r || r.source !== "CUSTOMER") throw new NotFoundException("Report not found.");
    await prisma.marketPrice.delete({ where: { id } });
    return { ok: true };
  }

  /** Dismiss every report of one product */
  @Delete("admin/pricing/reports")
  async dismissReports(@Req() req: Request, @Query("productId") productId?: string) {
    await admin(req);
    if (!productId) throw new BadRequestException("Choose a product.");
    const { count } = await prisma.marketPrice.deleteMany({ where: { productId, source: "CUSTOMER" } });
    return { dismissed: count };
  }

  @Get("admin/pricing/history")
  async history(@Req() req: Request, @Query("productId") productId?: string, @Query("reason") reason?: string) {
    await admin(req);
    const where: Prisma.PriceChangeWhereInput = {
      ...(productId ? { productId } : {}),
      ...(reason === "AUTO" ? { reason: { in: ["AUTO", "LOW_MARGIN"] } } : {}),
    };
    return prisma.priceChange.findMany({
      where,
      orderBy: { createdAt: "desc" },
      take: 300,
      include: { product: { select: { name: true, sku: true } } },
    });
  }

  /** Customer: "cheaper elsewhere". Shown to the admin only; it never changes a price by itself. */
  @Post("products/:id/market-price")
  async customerReport(@Req() req: Request, @Param("id") productId: string, @Body() b: { price: number; seller?: string; note?: string }) {
    const user = await authenticate(req);
    if (user.role !== "SHOP_OWNER") throw new ForbiddenException();
    const today = await prisma.marketPrice.count({
      where: { productId, userId: user.id, createdAt: { gte: new Date(Date.now() - DAY) } },
    });
    if (today) throw new BadRequestException("You already reported this product today. Thank you!");
    const product = await prisma.product.findUnique({ where: { id: productId }, select: { mrp: true } });
    if (!product) throw new NotFoundException("Product not found.");
    const price = Number(b?.price);
    if (!Number.isFinite(price) || price <= 0 || (product.mrp > 0 && price > product.mrp))
      throw new BadRequestException("Price must be above 0 and not above MRP.");
    const text = (v: unknown) => (typeof v === "string" && v.trim() ? v.trim().slice(0, 200) : null);
    const saved = await prisma.marketPrice.create({
      data: { productId, price: cleanMoney(price), source: "CUSTOMER", seller: text(b.seller), note: text(b.note), userId: user.id },
    });
    return { id: saved.id };
  }
}
