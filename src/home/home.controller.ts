// src/home/home.controller.ts
//   Customer: the home page                              GET  home
//               ?part=top   what is seen first (category circles, Trending); ?part=rest   everything below
//   Admin:    built-in sections (profitable, brand leader, special offers)
//                                                        GET  admin/home-blocks, PUT admin/home-blocks/:key
//             manufacturer logos                         GET  admin/brand-logos, PUT admin/brand-logos/:brandId
import { createHash } from "node:crypto";
import { BadRequestException, Body, Controller, ForbiddenException, Get, NotFoundException, Param, Put, Query, Req } from "@nestjs/common";
import type { Request } from "express";
import { prisma } from "../lib/prisma";
import { notifyCustomers, withdrawMessage } from "../lib/customer-messages";
import { readCards } from "../lib/product-cards";
import { ifTableExists } from "../lib/missing-table";
import { authenticate } from "../transport";
import { BLOCK_KEYS, type Block, type BlockKey, buildSections, categoryCounts, DEFAULT_MIN_DISCOUNT, discountOf, type HomeProduct, type HomeSectionIds, type Sales } from "./home-sections";

const DAY = 864e5;
const VISIBLE = { status: true, sellPrice: { gt: 0 } } as const;

async function admin(req: Request) {
  const user = await authenticate(req);
  if (user.role !== "ADMIN") throw new ForbiddenException();
}

const readLogos = () => ifTableExists(() => prisma.brandLogo.findMany({ select: { brandId: true, url: true } }), []);

/** Saved settings, with the defaults for sections nobody has changed */
async function readBlocks(): Promise<Block[]> {
  const rows = await ifTableExists(() => prisma.homeBlock.findMany(), []);
  return BLOCK_KEYS.map((key) => {
    const r = rows.find((x) => x.key === key);
    return {
      key,
      isVisible: r?.isVisible ?? true,
      mode: r?.mode === "PICK" ? "PICK" : "AUTO",
      minDiscount: r?.minDiscount ?? DEFAULT_MIN_DISCOUNT,
      productIds: r?.productIds ?? [],
    };
  });
}

const DEFAULT_BLOCKS: Block[] = BLOCK_KEYS.map((key) => ({ key, isVisible: true, mode: "AUTO", minDiscount: DEFAULT_MIN_DISCOUNT, productIds: [] }));

/** The products of each section, read live. A section left with nothing to show is dropped. */
async function withCards(sections: HomeSectionIds[]) {
  const card = await readCards([...new Set(sections.flatMap((s) => s.ids))]);
  return sections.map(({ ids, ...s }) => ({ ...s, products: ids.flatMap((id) => card.get(id) ?? []) })).filter((s) => s.products.length > 0);
}

/** Boxes ordered per product (cancelled orders and customer returns left out) */
async function readSales(): Promise<Sales> {
  const now = Date.now();
  const rows = await prisma.$queryRaw<{ productId: string; recent: number; halfYear: number; total: number }[]>`
    SELECT i."productId" AS "productId",
           COALESCE(SUM(i.quantity - i."returnedQuantity") FILTER (WHERE o."orderDate" >= ${new Date(now - 30 * DAY)}), 0)::int AS recent,
           COALESCE(SUM(i.quantity - i."returnedQuantity") FILTER (WHERE o."orderDate" >= ${new Date(now - 180 * DAY)}), 0)::int AS "halfYear",
           SUM(i.quantity - i."returnedQuantity")::int AS total
    FROM "OrderItem" i JOIN "Order" o ON o.id = i."orderId"
    WHERE o.status::text <> 'CANCELLED'
    GROUP BY 1`;
  return new Map(rows.map((r) => [r.productId, r]));
}

async function readPurchased(userId: string) {
  const rows = await prisma.$queryRaw<{ productId: string }[]>`
    SELECT i."productId" AS "productId"
    FROM "OrderItem" i JOIN "Order" o ON o.id = i."orderId"
    WHERE o."userId" = ${userId} AND o.status::text <> 'CANCELLED' AND i.quantity > i."returnedQuantity"
    GROUP BY 1 ORDER BY MAX(o."orderDate") DESC, 1`;
  return rows.map((r) => r.productId);
}

const readProducts = (): Promise<HomeProduct[]> =>
  prisma.product.findMany({
    where: VISIBLE,
    select: { id: true, category: true, brandId: true, genericId: true, mrp: true, sellPrice: true, availability: true, createdAt: true },
  });

/**
 * The heavy part of the home page, the same for every customer: all visible products, how much each one sold, and
 * company names. It only decides WHICH products a section shows, so it may be a minute old. What the cards show
 * (price, name, photo, hidden or not) and the admin's section settings are read live on every call.
 */
type Shared = { products: HomeProduct[]; sales: Sales; brands: { id: string; name: string }[] };
const SHARED_MS = 60_000;
let shared: { at: number; data: Promise<Shared> } | null = null;
function readShared(): Promise<Shared> {
  if (shared && Date.now() - shared.at < SHARED_MS) return shared.data;
  const data = Promise.all([readProducts(), readSales(), prisma.brand.findMany({ select: { id: true, name: true } })]).then(
    ([products, sales, brands]) => ({ products, sales, brands }),
  );
  const mine = (shared = { at: Date.now(), data });
  data.catch(() => { if (shared === mine) shared = null; }); // failed: the next call tries again
  return data;
}

/** Special offers the admin picked: customers get one notification when products are added */
async function announceOffers(before: Block, now: Block) {
  // one message per list of products, so saving the same list again does not send it again
  const live = (b: Block) => (b.isVisible && b.mode === "PICK" ? b.productIds : []);
  const id = (ids: string[]) => `home-offers-${createHash("sha256").update([...ids].sort().join()).digest("hex").slice(0, 24)}`;
  const [old, ids] = [live(before), live(now)];
  if (id(old) === id(ids)) return;
  const added = ids.filter((x) => !old.includes(x));
  // products only taken away: the message customers already have stays
  if (ids.length && !added.length) return;
  if (old.length) await withdrawMessage("OFFER", id(old));
  if (!added.length) return;
  const names = (await prisma.product.findMany({ where: { ...VISIBLE, id: { in: added } }, select: { name: true }, take: 3 })).map((p) => p.name);
  if (!names.length) return;
  const more = added.length - names.length;
  await notifyCustomers({ kind: "OFFER", sourceId: id(ids), title: "New special offers", body: names.join(", ") + (more > 0 ? ` and ${more} more` : ""), link: "/#SPECIAL_OFFER" });
}

@Controller()
export class HomeController {
  @Get("home")
  async home(@Req() req: Request, @Query("part") part?: string) {
    // The shared part does not depend on who asks, so it does not wait for the session check
    const common = readShared();
    common.catch(() => {}); // awaited below; a failed session check must not leave it unhandled
    const user = await authenticate(req);

    if (part === "top") {
      const { products, sales } = await common;
      const sections = buildSections(products, sales, [], DEFAULT_BLOCKS).filter((s) => s.key === "TRENDING");
      return { categories: categoryCounts(products), manufacturers: [], sections: await withCards(sections) };
    }

    const [{ products, sales, brands }, purchased, blocks, logos] = await Promise.all([common, readPurchased(user.id), readBlocks(), readLogos()]);
    const perBrand = new Map<string, number>();
    for (const p of products) if (p.brandId) perBrand.set(p.brandId, (perBrand.get(p.brandId) ?? 0) + 1);
    const logo = new Map(logos.map((l) => [l.brandId, l.url]));
    const sections = buildSections(products, sales, purchased, blocks).filter((s) => part !== "rest" || s.key !== "TRENDING");
    return {
      categories: part === "rest" ? [] : categoryCounts(products),
      // with a logo first, then the companies with most products
      manufacturers: brands
        .filter((b) => perBrand.has(b.id))
        .map((b) => ({ id: b.id, name: b.name, logo: logo.get(b.id) ?? null, count: perBrand.get(b.id)! }))
        .sort((a, b) => Number(!!b.logo) - Number(!!a.logo) || b.count - a.count || a.name.localeCompare(b.name)),
      sections: await withCards(sections),
    };
  }

  /** Settings, plus how many products have each discount (so the form can show what a rule matches) */
  @Get("admin/home-blocks")
  async blocks(@Req() req: Request) {
    await admin(req);
    const [blocks, products] = await Promise.all([readBlocks(), readProducts()]);
    const discounts: Record<number, number> = {};
    for (const p of products) if (p.availability) discounts[discountOf(p)] = (discounts[discountOf(p)] ?? 0) + 1;
    return { blocks, discounts };
  }

  @Put("admin/home-blocks/:key")
  async saveBlock(@Req() req: Request, @Param("key") key: string, @Body() b: Record<string, unknown>) {
    await admin(req);
    if (!BLOCK_KEYS.includes(key as BlockKey)) throw new NotFoundException("Section not found.");
    if (typeof b?.isVisible !== "boolean") throw new BadRequestException("Choose whether the section is shown.");
    if (b.mode !== "AUTO" && b.mode !== "PICK") throw new BadRequestException("Choose a rule or picked products.");
    const minDiscount = Number(b.minDiscount);
    if (!Number.isFinite(minDiscount) || minDiscount < 1 || minDiscount > 100) throw new BadRequestException("Discount: enter 1 to 100.");
    if (!Array.isArray(b.productIds) || !b.productIds.every((x) => typeof x === "string")) throw new BadRequestException("Invalid product list.");
    const productIds = [...new Set(b.productIds as string[])];
    if (productIds.length > 100) throw new BadRequestException("Pick at most 100 products.");
    if (b.mode === "PICK" && !productIds.length) throw new BadRequestException("Pick at least one product, or hide the section.");
    const data = { isVisible: b.isVisible, mode: b.mode, minDiscount, productIds };
    const before = (await readBlocks()).find((x) => x.key === key)!;
    const saved = await prisma.homeBlock.upsert({ where: { key }, update: data, create: { key, ...data } });
    if (key === "SPECIAL_OFFER") await announceOffers(before, { ...before, ...data, mode: b.mode });
    return saved;
  }

  @Get("admin/brand-logos")
  async logos(@Req() req: Request) {
    await admin(req);
    const [brands, counts, logos] = await Promise.all([
      prisma.brand.findMany({ select: { id: true, name: true } }),
      prisma.product.groupBy({ by: ["brandId"], where: VISIBLE, _count: { _all: true } }),
      readLogos(),
    ]);
    const count = new Map(counts.map((c) => [c.brandId, c._count._all]));
    const logo = new Map(logos.map((l) => [l.brandId, l.url]));
    return brands
      .map((b) => ({ ...b, count: count.get(b.id) ?? 0, logo: logo.get(b.id) ?? null }))
      .sort((a, b) => b.count - a.count || a.name.localeCompare(b.name));
  }

  /** url: a picture from the media library; empty = remove the logo */
  @Put("admin/brand-logos/:brandId")
  async saveLogo(@Req() req: Request, @Param("brandId") brandId: string, @Body() b: { url?: unknown }) {
    await admin(req);
    const url = typeof b?.url === "string" ? b.url.trim() : "";
    if (url && !/^https:\/\/\S+$/.test(url)) throw new BadRequestException("Choose a picture from the media library.");
    if (!(await prisma.brand.findUnique({ where: { id: brandId }, select: { id: true } }))) throw new NotFoundException("Company not found.");
    if (url) await prisma.brandLogo.upsert({ where: { brandId }, update: { url }, create: { brandId, url } });
    else await prisma.brandLogo.deleteMany({ where: { brandId } });
    return { ok: true };
  }
}
