// src/lib/product-cards.ts
// Products as customers see them, read with ONE query. (Prisma's `select: { brand, generic, stock }` sends one
// more query per relation, and every query is a trip to the database.) Prices are always live, never cached.
import { Prisma, type ProductCategory } from "@prisma/client";
import { prisma } from "./prisma";

type Name = { name: string } | null;
export type CardRow = { id: string; name: string; slug: string; image: string; mrp: number; sellPrice: number; generic: Name; brand: Name };
export type ProductRow = CardRow & {
  category: ProductCategory; sku: string; availability: boolean; brandId: string | null; genericId: string | null; stock: number;
  /** most boxes one shop can order at a time */
  orderLimit: number;
};

type Flat = Omit<ProductRow, "generic" | "brand"> & { genericName: string | null; brandName: string | null };
const name = (n: string | null): Name => (n === null ? null : { name: n });

/** What customers can see: not hidden, and with a price (prices are set in Admin > Pricing) */
export const VISIBLE = Prisma.sql`p.status AND p."sellPrice" > 0`;

export async function readVisibleProducts(where: Prisma.Sql = Prisma.sql`TRUE`, limit?: number): Promise<ProductRow[]> {
  const rows = await prisma.$queryRaw<Flat[]>`
    SELECT p.id, p.name, p.slug, p.image, p.mrp, p."sellPrice", p.category::text AS category, p.sku, p.availability, p."orderLimit",
           p."brandId", p."genericId", g.name AS "genericName", b.name AS "brandName", COALESCE(s.quantity, 0) AS stock
    FROM "Product" p
    LEFT JOIN "Generic" g ON g.id = p."genericId"
    LEFT JOIN "Brand" b ON b.id = p."brandId"
    LEFT JOIN "Stock" s ON s."productId" = p.id
    WHERE ${VISIBLE} AND (${where})
    ORDER BY p."createdAt" DESC, p.id
    ${limit ? Prisma.sql`LIMIT ${limit}` : Prisma.empty}`;
  return rows.map(({ genericName, brandName, ...p }) => ({ ...p, generic: name(genericName), brand: name(brandName) }));
}

/** Only what a product card shows, by product id */
export async function readCards(ids: string[]): Promise<Map<string, CardRow>> {
  if (!ids.length) return new Map();
  const rows = await readVisibleProducts(Prisma.sql`p.id = ANY(${ids}::text[])`);
  return new Map(rows.map((p) => [p.id, { id: p.id, name: p.name, slug: p.slug, image: p.image, mrp: p.mrp, sellPrice: p.sellPrice, generic: p.generic, brand: p.brand }]));
}
