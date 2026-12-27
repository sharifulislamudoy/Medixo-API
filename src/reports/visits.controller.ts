// src/reports/visits.controller.ts — Activities > All-time visits (admin)
//   GET admin/reports/visits           every product and page shop owners have opened, since tracking began
//   GET admin/reports/visits?userId=   the same for one shop
import { Controller, ForbiddenException, Get, Query, Req } from "@nestjs/common";
import type { Request } from "express";
import { prisma } from "../lib/prisma";
import { authenticate } from "../transport";

type Tally = { views: number; users: Set<string>; lastAt: Date };

/** The browser reports paths percent-encoded; a broken encoding is kept as it came */
const decode = (s: string) => {
  try {
    return decodeURIComponent(s);
  } catch {
    return s;
  }
};

/** "/products/napa-500?x=1" → the product's slug; any other path → null */
const productSlug = (path: string) => path.match(/^\/products\/([^/]+)$/)?.[1] ?? null;

/** Each invoice has its own address: count them all as one "order details" page */
const pageKey = (path: string) => (/^\/orders\/[^/]+$/.test(path) ? "/orders/*" : path);

function add(map: Map<string, Tally>, key: string, userId: string, views: number, at: Date) {
  const t = map.get(key);
  if (!t) return void map.set(key, { views, users: new Set([userId]), lastAt: at });
  t.views += views;
  t.users.add(userId);
  if (at > t.lastAt) t.lastAt = at;
}

const byViews = (a: { views: number; lastAt: Date }, b: { views: number; lastAt: Date }) => b.views - a.views || +b.lastAt - +a.lastAt;

@Controller("admin/reports/visits")
export class VisitsReportController {
  @Get()
  async summary(@Req() req: Request, @Query("userId") userId?: string) {
    if ((await authenticate(req)).role !== "ADMIN") throw new ForbiddenException();
    const where = { user: { role: "SHOP_OWNER" as const }, ...(userId ? { userId: String(userId) } : {}) };
    // Counted in the database, so the full history never has to be loaded
    const [groups, first] = await Promise.all([
      prisma.pageView.groupBy({ by: ["page", "userId"], where, _count: { _all: true }, _max: { timestamp: true } }),
      prisma.pageView.aggregate({ where, _min: { timestamp: true } }),
    ]);

    const products = new Map<string, Tally>();
    const pages = new Map<string, Tally>();
    for (const g of groups) {
      const path = decode(g.page.split(/[?#]/)[0]).replace(/(.)\/+$/, "$1") || "/";
      const slug = productSlug(path);
      add(slug ? products : pages, slug ?? pageKey(path), g.userId, g._count._all, g._max.timestamp!);
    }

    const known = new Map(
      (await prisma.product.findMany({ where: { slug: { in: [...products.keys()] } }, select: { slug: true, name: true, image: true } })).map((p) => [p.slug, p]),
    );
    const row = (t: Tally) => ({ views: t.views, shops: t.users.size, lastAt: t.lastAt });
    const total = (m: Map<string, Tally>) => [...m.values()].reduce((s, t) => s + t.views, 0);
    return {
      since: first._min.timestamp,
      totals: { productViews: total(products), pageViews: total(pages) },
      // name is null when the product was deleted or its address changed
      products: [...products].map(([slug, t]) => ({ slug, name: known.get(slug)?.name ?? null, image: known.get(slug)?.image ?? null, ...row(t) })).sort(byViews),
      pages: [...pages].map(([page, t]) => ({ page, ...row(t) })).sort(byViews),
    };
  }
}
