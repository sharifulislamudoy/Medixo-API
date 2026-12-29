// src/public/public-catalog.controller.ts — what anyone (and Google) may read without signing in.
// The customer site's public pages (medicine pages, sitemap, contact, coverage) are made from this.
//   GET public/products?page=1       names for the public list, 100 a page
//   GET public/product-slugs         every product address, for the sitemap
//   GET public/products/:slug        one product, others with the same generic, others of the same company
//   GET public/company               contact details (Admin > Settings, invoice part) and delivery codes
// Never send a price, cost, stock or order limit from here: those are for signed-in shops only.
import { Controller, Get, NotFoundException, Param, Query } from "@nestjs/common";
import { Prisma } from "@prisma/client";
import { getAppSettings } from "../lib/offers";
import { prisma } from "../lib/prisma";
import { VISIBLE } from "../lib/product-cards";

const PAGE_SIZE = 100;
const RELATED = 12;

type PublicProduct = { name: string; slug: string; image: string; category: string; generic: string | null; brand: string | null };

const FROM = Prisma.sql`
  FROM "Product" p
  LEFT JOIN "Generic" g ON g.id = p."genericId"
  LEFT JOIN "Brand" b ON b.id = p."brandId"
  WHERE ${VISIBLE}`;
const COLUMNS = Prisma.sql`p.name, p.slug, p.image, p.category::text AS category, g.name AS generic, b.name AS brand`;

@Controller("public")
export class PublicCatalogController {
  @Get("products")
  async list(@Query("page") pageText?: string) {
    const page = Math.min(Math.max(Math.trunc(Number(pageText)) || 1, 1), 10_000);
    const [products, [{ total }]] = await Promise.all([
      prisma.$queryRaw<PublicProduct[]>`SELECT ${COLUMNS} ${FROM} ORDER BY p.name, p.id LIMIT ${PAGE_SIZE} OFFSET ${(page - 1) * PAGE_SIZE}`,
      prisma.$queryRaw<{ total: number }[]>`SELECT COUNT(*)::int AS total ${FROM}`,
    ]);
    return { page, pages: Math.max(1, Math.ceil(total / PAGE_SIZE)), total, products };
  }

  @Get("product-slugs")
  async slugs() {
    const rows = await prisma.$queryRaw<{ slug: string }[]>`SELECT p.slug ${FROM} ORDER BY p.slug`;
    return rows.map((r) => r.slug);
  }

  @Get("products/:slug")
  async one(@Param("slug") slug: string) {
    const [found] = await prisma.$queryRaw<(PublicProduct & { id: string; genericId: string | null; brandId: string | null })[]>`
      SELECT ${COLUMNS}, p.id, p."genericId", p."brandId" ${FROM} AND p.slug = ${slug}`;
    if (!found) throw new NotFoundException("Product not found.");
    const { id, genericId, brandId, ...product } = found;
    // the next ones by name, then from the start again: this way every product is linked from some other page
    const others = (same: Prisma.Sql) => prisma.$queryRaw<PublicProduct[]>`
      SELECT ${COLUMNS} ${FROM} AND ${same} AND p.id <> ${id}
      ORDER BY (p.name, p.id) > (${product.name}, ${id}) DESC, p.name, p.id LIMIT ${RELATED}`;
    const [sameGeneric, sameBrand] = await Promise.all([
      genericId ? others(Prisma.sql`p."genericId" = ${genericId}`) : [],
      brandId ? others(Prisma.sql`p."brandId" = ${brandId}`) : [],
    ]);
    return { product, sameGeneric, sameBrand };
  }

  @Get("company")
  async company() {
    const [s, codes] = await Promise.all([
      getAppSettings(prisma),
      prisma.deliveryCode.findMany({ select: { code: true, areas: { select: { name: true }, orderBy: { name: "asc" } } }, orderBy: { code: "asc" } }),
    ]);
    return {
      name: s.invoiceCompany, address: s.invoiceAddress, phone: s.invoicePhone, email: s.invoiceEmail,
      deliveryCodes: codes.map((c) => ({ code: c.code, areas: c.areas.map((a) => a.name) })),
    };
  }
}
