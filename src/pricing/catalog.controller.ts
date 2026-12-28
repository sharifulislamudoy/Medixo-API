// src/pricing/catalog.controller.ts
// Admin > Products: one list for product details AND prices, with filters (generic, company,
// category, price status), sorting, and bulk price rules (preview → apply → undo).
import { BadRequestException, Body, Controller, ForbiddenException, Get, NotFoundException, Param, Post, Query, Req } from "@nestjs/common";
import type { Request } from "express";
import { Prisma, ProductCategory } from "@prisma/client";
import { prisma } from "../lib/prisma";
import { authenticate } from "../transport";
import { analyse, getSettings, type PriceAnalysis } from "../lib/pricing";
import { OrderLimitInputError, readOrderLimit } from "../lib/order-limit";
import { cleanMoney, toPaisa } from "../lib/invoice";
import { BulkInputError, bulkPriceFor, checkAction, describeAction, SKIP_TEXT, type BulkAction } from "../lib/bulk-price";

async function admin(req: Request) {
  const user = await authenticate(req);
  if (user.role !== "ADMIN") throw new ForbiddenException();
  return user.id;
}

export type CatalogFilter = {
  q?: string;
  genericId?: string;
  brandId?: string;
  category?: string;
  /** "active" | "hidden" */
  status?: string;
  /** a price status (NO_PRICE, BELOW_MIN, COST_TOO_HIGH, NO_COST, OK) or "ALERT" = needs attention */
  price?: string;
};

const CATEGORIES = Object.values(ProductCategory) as string[];
const PRICE_FILTERS = ["NO_PRICE", "BELOW_MIN", "COST_TOO_HIGH", "NO_COST", "OK", "ALERT"];
/** statuses listed under "Needs attention" (no cost is shown as a count only) */
export const ATTENTION = ["NO_PRICE", "BELOW_MIN", "COST_TOO_HIGH"];

/** "none" as generic / company = products without one */
export function catalogWhere(f: CatalogFilter): Prisma.ProductWhereInput {
  const q = typeof f.q === "string" ? f.q.trim() : "";
  if (f.category && !CATEGORIES.includes(f.category)) throw new BadRequestException("Unknown category.");
  return {
    ...(f.genericId ? { genericId: f.genericId === "none" ? null : f.genericId } : {}),
    ...(f.brandId ? { brandId: f.brandId === "none" ? null : f.brandId } : {}),
    ...(f.category ? { category: f.category as ProductCategory } : {}),
    ...(f.status === "active" ? { status: true } : f.status === "hidden" ? { status: false } : {}),
    ...(q
      ? {
          OR: [
            { name: { contains: q, mode: "insensitive" } },
            { sku: { contains: q, mode: "insensitive" } },
            { generic: { name: { contains: q, mode: "insensitive" } } },
            { brand: { name: { contains: q, mode: "insensitive" } } },
          ],
        }
      : {}),
  };
}

const select = {
  id: true,
  name: true,
  sku: true,
  slug: true,
  category: true,
  image: true,
  imageStatus: true,
  status: true,
  orderLimit: true,
  mrp: true,
  costPrice: true,
  sellPrice: true,
  createdAt: true,
  genericId: true,
  brandId: true,
  generic: { select: { id: true, name: true } },
  brand: { select: { id: true, name: true } },
  stock: { select: { quantity: true } },
} satisfies Prisma.ProductSelect;

type Row = Prisma.ProductGetPayload<{ select: typeof select }>;
export type CatalogItem = Omit<Row, "stock"> & { stock: number; analysis: PriceAnalysis; offMrp: number | null };

/** Every product matching the filter, with its price analysis (4–5k products: fine in memory). */
export async function loadCatalog(f: CatalogFilter, tx: Prisma.TransactionClient | typeof prisma = prisma): Promise<CatalogItem[]> {
  if (f.price && !PRICE_FILTERS.includes(f.price)) throw new BadRequestException("Unknown price filter.");
  const [rows, settings] = await Promise.all([tx.product.findMany({ where: catalogWhere(f), select }), getSettings(tx)]);
  const items = rows.map((p) => ({
    ...p,
    stock: p.stock?.quantity ?? 0,
    offMrp: p.mrp > 0 && p.sellPrice > 0 ? Math.round(((p.mrp - p.sellPrice) / p.mrp) * 10000) / 100 : null,
    analysis: analyse({ cost: p.costPrice, price: p.sellPrice, mrp: p.mrp }, settings),
  }));
  if (!f.price) return items;
  if (f.price === "ALERT") return items.filter((p) => ATTENTION.includes(p.analysis.status));
  return items.filter((p) => p.analysis.status === f.price);
}

/** What sorting needs from a product */
type Sortable = {
  name: string;
  sku: string;
  category: string;
  createdAt: Date;
  mrp: number;
  sellPrice: number;
  stock?: number;
  generic: { name: string } | null;
  brand: { name: string } | null;
  analysis: PriceAnalysis;
};

const offMrpOf = (p: Sortable) => (p.mrp > 0 && p.sellPrice > 0 ? (p.mrp - p.sellPrice) / p.mrp : null);
/** null = no value (no generic, no margin…): always listed last */
const SORTS: Record<string, (p: Sortable) => string | number | null> = {
  newest: (p) => new Date(p.createdAt).getTime(),
  name: (p) => p.name.toLowerCase(),
  sku: (p) => p.sku,
  generic: (p) => p.generic?.name.toLowerCase() ?? null,
  brand: (p) => p.brand?.name.toLowerCase() ?? null,
  category: (p) => p.category,
  stock: (p) => p.stock ?? 0,
  mrp: (p) => p.mrp,
  sellPrice: (p) => p.sellPrice,
  offMrp: offMrpOf,
  margin: (p) => p.analysis.margin,
};

/** Sorts in place. `get` picks the product out of each item (an alert holds its product). */
export function sortBy<T>(items: T[], get: (x: T) => Sortable, sort = "newest", dir = sort === "newest" ? "desc" : "asc") {
  const key = SORTS[sort] ?? SORTS.newest;
  const sign = dir === "desc" ? -1 : 1;
  return items.sort((a, b) => {
    const x = key(get(a));
    const y = key(get(b));
    if (x === null || y === null) {
      if (x !== y) return x === null ? 1 : -1;
    } else if (x < y) return -sign;
    else if (x > y) return sign;
    return get(a).name.localeCompare(get(b).name);
  });
}

export const sortCatalog = (items: CatalogItem[], sort?: string, dir?: string) => sortBy(items, (p) => p, sort, dir);

type BulkTarget = { productIds?: unknown; filter?: CatalogFilter };

/** Products a bulk rule applies to: the ticked ones, or everything matching the filter */
async function bulkTargets(t: BulkTarget, tx: Prisma.TransactionClient | typeof prisma) {
  if (Array.isArray(t?.productIds)) {
    const ids = [...new Set(t.productIds.filter((x): x is string => typeof x === "string"))];
    if (!ids.length) throw new BadRequestException("No products selected.");
    if (ids.length > 10000) throw new BadRequestException("Too many products.");
    return loadCatalog({}, tx).then((all) => {
      const want = new Set(ids);
      return all.filter((p) => want.has(p.id));
    });
  }
  if (t?.filter && typeof t.filter === "object") return loadCatalog(t.filter, tx);
  throw new BadRequestException("Select products or use a filter.");
}

function describeTarget(t: BulkTarget, n: number, names: { generic?: string; brand?: string }) {
  if (Array.isArray(t.productIds)) return `${n} selected product(s)`;
  const f = t.filter ?? {};
  const parts = [
    f.category && `Category: ${f.category.replace(/_/g, " ")}`,
    f.brandId && `Company: ${f.brandId === "none" ? "none" : names.brand ?? f.brandId}`,
    f.genericId && `Generic: ${f.genericId === "none" ? "none" : names.generic ?? f.genericId}`,
    f.status && `Status: ${f.status}`,
    f.price && `Price: ${f.price}`,
    f.q && `Search: "${f.q}"`,
  ].filter(Boolean);
  return parts.length ? parts.join(" · ") : "All products";
}

function run(items: CatalogItem[], action: BulkAction) {
  return items.map((p) => ({
    p,
    out: bulkPriceFor({ id: p.id, mrp: p.mrp, costPrice: p.costPrice, sellPrice: p.sellPrice, minMargin: p.analysis.minMargin }, action),
  }));
}


@Controller()
export class CatalogController {
  /** Products list: filters + sort + page. Also returns the ids of ALL matches (for "select all matching"). */
  @Get("admin/catalog")
  async list(
    @Req() req: Request,
    @Query() qs: CatalogFilter & { sort?: string; dir?: string; page?: string; pageSize?: string },
  ) {
    await admin(req);
    const items = sortCatalog(await loadCatalog(qs), qs.sort, qs.dir);
    const pageSize = Math.min(200, Math.max(10, Number(qs.pageSize) || 50));
    const pages = Math.max(1, Math.ceil(items.length / pageSize));
    const page = Math.min(pages, Math.max(1, Number(qs.page) || 1));
    const counts = items.reduce<Record<string, number>>((c, p) => ((c[p.analysis.status] = (c[p.analysis.status] ?? 0) + 1), c), {});
    return { total: items.length, page, pages, pageSize, counts, items: items.slice((page - 1) * pageSize, page * pageSize) };
  }

  /** Choices for the filter boxes, with product counts */
  @Get("admin/catalog/facets")
  async facets(@Req() req: Request) {
    await admin(req);
    const [byBrand, byGeneric, byCategory, brands, generics] = await Promise.all([
      prisma.product.groupBy({ by: ["brandId"], _count: { _all: true } }),
      prisma.product.groupBy({ by: ["genericId"], _count: { _all: true } }),
      prisma.product.groupBy({ by: ["category"], _count: { _all: true } }),
      prisma.brand.findMany({ select: { id: true, name: true } }),
      prisma.generic.findMany({ select: { id: true, name: true } }),
    ]);
    const list = (rows: { id: string; name: string }[], counts: Map<string | null, number>) =>
      rows
        .filter((r) => counts.get(r.id))
        .map((r) => ({ id: r.id, name: r.name, count: counts.get(r.id)! }))
        .sort((a, b) => a.name.localeCompare(b.name));
    const bc = new Map(byBrand.map((r) => [r.brandId, r._count._all]));
    const gc = new Map(byGeneric.map((r) => [r.genericId, r._count._all]));
    return {
      brands: list(brands, bc),
      generics: list(generics, gc),
      noBrand: bc.get(null) ?? 0,
      noGeneric: gc.get(null) ?? 0,
      categories: byCategory.map((r) => ({ value: r.category, count: r._count._all })).sort((a, b) => a.value.localeCompare(b.value)),
    };
  }

  /** One product with prices and analysis (the edit form opens from Products and from Pricing alerts) */
  @Get("admin/catalog/:id")
  async one(@Req() req: Request, @Param("id") id: string) {
    await admin(req);
    const p = await prisma.product.findUnique({ where: { id }, select: { id: true } });
    if (!p) throw new NotFoundException("Product not found.");
    const all = await loadCatalog({});
    return all.find((x) => x.id === id);
  }

  /** One order limit for many products: the ticked ones, or everything matching the filter */
  @Post("admin/catalog/order-limit")
  async orderLimit(@Req() req: Request, @Body() b: BulkTarget & { orderLimit?: unknown }) {
    await admin(req);
    let orderLimit: number | undefined;
    try {
      orderLimit = readOrderLimit(b?.orderLimit);
    } catch (e) {
      if (e instanceof OrderLimitInputError) throw new BadRequestException(e.message);
      throw e;
    }
    if (orderLimit === undefined) throw new BadRequestException("Type the order limit.");
    const items = await bulkTargets(b, prisma);
    if (!items.length) throw new BadRequestException("No products match.");
    const { count } = await prisma.product.updateMany({ where: { id: { in: items.map((p) => p.id) } }, data: { orderLimit } });
    return { updated: count, orderLimit };
  }

  /** Bulk rule, dry run: what would change. Nothing is saved. */
  @Post("admin/pricing/bulk/preview")
  async preview(@Req() req: Request, @Body() b: BulkTarget & { action: unknown }) {
    await admin(req);
    const action = this.action(b?.action);
    const items = await bulkTargets(b, prisma);
    const results = run(items, action);
    const skipped: Record<string, number> = {};
    let change = 0, same = 0, capped = 0, raised = 0, up = 0, down = 0;
    const changes: object[] = [];
    const skippedRows: object[] = [];
    for (const { p, out } of results) {
      const base = { id: p.id, name: p.name, sku: p.sku, brand: p.brand?.name ?? null, mrp: p.mrp, cost: p.costPrice, oldPrice: p.sellPrice };
      if (out.kind === "same") same++;
      else if (out.kind === "skip") {
        skipped[out.reason] = (skipped[out.reason] ?? 0) + 1;
        if (skippedRows.length < 50) skippedRows.push({ ...base, reason: SKIP_TEXT[out.reason] });
      } else {
        change++;
        if (out.cappedAtMrp) capped++;
        if (out.raisedToMin) raised++;
        if (out.newPrice > p.sellPrice) up++;
        else down++;
        if (changes.length < 200)
          changes.push({
            ...base,
            newPrice: out.newPrice,
            oldOffMrp: p.offMrp,
            newOffMrp: p.mrp > 0 ? Math.round(((p.mrp - out.newPrice) / p.mrp) * 10000) / 100 : null,
            oldMargin: p.analysis.margin,
            newMargin: p.costPrice > 0 ? Math.round(((out.newPrice - p.costPrice) / p.costPrice) * 10000) / 100 : null,
            cappedAtMrp: out.cappedAtMrp,
            raisedToMin: out.raisedToMin,
          });
      }
    }
    return {
      description: describeAction(action),
      total: items.length,
      change,
      same,
      up,
      down,
      capped,
      raised,
      minMargin: items[0]?.analysis.minMargin ?? null,
      skipped: Object.entries(skipped).map(([reason, count]) => ({ reason, text: SKIP_TEXT[reason as keyof typeof SKIP_TEXT], count })),
      changes,
      skippedRows,
    };
  }

  /** Bulk rule, for real. Worked out again inside the transaction from the current prices. */
  @Post("admin/pricing/bulk/apply")
  async apply(@Req() req: Request, @Body() b: BulkTarget & { action: unknown }) {
    const actorId = await admin(req);
    const action = this.action(b?.action);
    const names = {
      brand: b?.filter?.brandId && b.filter.brandId !== "none"
        ? (await prisma.brand.findUnique({ where: { id: b.filter.brandId }, select: { name: true } }))?.name
        : undefined,
      generic: b?.filter?.genericId && b.filter.genericId !== "none"
        ? (await prisma.generic.findUnique({ where: { id: b.filter.genericId }, select: { name: true } }))?.name
        : undefined,
    };
    return prisma.$transaction(
      async (tx) => {
        const items = await bulkTargets(b, tx);
        if (!items.length) throw new BadRequestException("No products match.");
        // lock these rows so nobody changes them half-way
        await tx.$queryRaw`SELECT id FROM "Product" WHERE id = ANY(${items.map((p) => p.id)}::text[]) FOR UPDATE`;
        const fresh = new Map(
          (await tx.product.findMany({ where: { id: { in: items.map((p) => p.id) } }, select: { id: true, mrp: true, costPrice: true, sellPrice: true } })).map((p) => [p.id, p]),
        );
        const results = run(
          items.map((p) => ({ ...p, ...fresh.get(p.id)! })),
          action,
        );
        const changes = results.flatMap(({ p, out }) => (out.kind === "change" ? [{ p, newPrice: out.newPrice }] : []));
        if (!changes.length) throw new BadRequestException("Nothing would change.");
        const batch = await tx.priceBatch.create({
          data: {
            description: `${describeAction(action)} · ${describeTarget(b, items.length, names)}`,
            spec: { action, target: Array.isArray(b.productIds) ? { productIds: items.map((p) => p.id) } : { filter: b.filter } } as Prisma.InputJsonValue,
            count: changes.length,
            actorId,
          },
        });
        await tx.$executeRaw`
          UPDATE "Product" AS p
          SET "sellPrice" = v.price,
              "profitMargin" = CASE WHEN p."costPrice" > 0 THEN ROUND(((v.price - p."costPrice") / p."costPrice" * 100)::numeric, 2)::float8 ELSE 0 END,
              "priceKeptAtCost" = NULL,
              "updatedAt" = NOW()
          FROM (SELECT unnest(${changes.map((c) => c.p.id)}::text[]) AS id, unnest(${changes.map((c) => c.newPrice)}::float8[]) AS price) AS v
          WHERE p.id = v.id`;
        await tx.priceChange.createMany({
          data: changes.map(({ p, newPrice }) => ({
            productId: p.id,
            oldPrice: cleanMoney(p.sellPrice),
            newPrice,
            cost: cleanMoney(p.costPrice),
            reason: "BULK" as const,
            actorId,
            batchId: batch.id,
          })),
        });
        const skipped = results.filter((r) => r.out.kind === "skip").length;
        return { batchId: batch.id, description: batch.description, changed: changes.length, same: results.length - changes.length - skipped, skipped };
      },
      { timeout: 120_000, maxWait: 20_000 },
    );
  }

  @Get("admin/pricing/bulk/batches")
  async batches(@Req() req: Request) {
    await admin(req);
    return prisma.priceBatch.findMany({ orderBy: { createdAt: "desc" }, take: 100 });
  }

  /** Puts back the old prices of a batch, but only on products whose price was not changed again since. */
  @Post("admin/pricing/bulk/:id/undo")
  async undo(@Req() req: Request, @Param("id") id: string) {
    const actorId = await admin(req);
    return prisma.$transaction(
      async (tx) => {
        const batch = await tx.priceBatch.findUnique({ where: { id } });
        if (!batch) throw new NotFoundException("Bulk change not found.");
        if (batch.undoneAt) throw new BadRequestException("This bulk change was already undone.");
        const rows = await tx.priceChange.findMany({ where: { batchId: id, reason: "BULK" } });
        await tx.$queryRaw`SELECT id FROM "Product" WHERE id = ANY(${rows.map((r) => r.productId)}::text[]) FOR UPDATE`;
        const now = new Map(
          (await tx.product.findMany({ where: { id: { in: rows.map((r) => r.productId) } }, select: { id: true, sellPrice: true, mrp: true, costPrice: true } })).map((p) => [p.id, p]),
        );
        const back = rows.filter((r) => {
          const p = now.get(r.productId);
          return p && toPaisa(p.sellPrice) === toPaisa(r.newPrice) && (p.mrp <= 0 || toPaisa(r.oldPrice) <= toPaisa(p.mrp));
        });
        if (back.length) {
          await tx.$executeRaw`
            UPDATE "Product" AS p
            SET "sellPrice" = v.price,
                "profitMargin" = CASE WHEN p."costPrice" > 0 THEN ROUND(((v.price - p."costPrice") / p."costPrice" * 100)::numeric, 2)::float8 ELSE 0 END,
                "priceKeptAtCost" = NULL,
                "updatedAt" = NOW()
            FROM (SELECT unnest(${back.map((r) => r.productId)}::text[]) AS id, unnest(${back.map((r) => r.oldPrice)}::float8[]) AS price) AS v
            WHERE p.id = v.id`;
          await tx.priceChange.createMany({
            data: back.map((r) => ({
              productId: r.productId,
              oldPrice: r.newPrice,
              newPrice: r.oldPrice,
              cost: cleanMoney(now.get(r.productId)!.costPrice),
              reason: "UNDO" as const,
              actorId,
              batchId: id,
            })),
          });
        }
        await tx.priceBatch.update({ where: { id }, data: { undoneAt: new Date() } });
        return { reverted: back.length, keptBecauseChangedAgain: rows.length - back.length };
      },
      { timeout: 120_000, maxWait: 20_000 },
    );
  }

  private action(a: unknown) {
    try {
      return checkAction(a);
    } catch (e) {
      if (e instanceof BulkInputError) throw new BadRequestException(e.message);
      throw e;
    }
  }
}

