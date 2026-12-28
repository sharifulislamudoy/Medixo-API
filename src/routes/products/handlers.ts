import { Prisma, ProductCategory } from "@prisma/client";
import { readVisibleProducts } from "../../lib/product-cards";

/**
 * GET products                                   every product customers can see, newest first
 * GET products?limit=48&company=&category=       only the first ones, so the products page can show them
 *                                                while the whole list is still loading
 */
export async function GET(request: Request) {
  const q = new URL(request.url).searchParams;
  const limit = Number(q.get("limit")) || undefined;
  if (limit !== undefined && (!Number.isInteger(limit) || limit < 1 || limit > 200))
    return Response.json({ error: "limit: 1 to 200" }, { status: 400 });
  const company = q.get("company");
  const category = q.get("category");
  if (category && !(category in ProductCategory)) return Response.json([]);
  try {
    const where = Prisma.sql`${company ? Prisma.sql`b.name = ${company}` : Prisma.sql`TRUE`}
      AND ${category ? Prisma.sql`p.category::text = ${category}` : Prisma.sql`TRUE`}`;
    const products = await readVisibleProducts(where, limit);
    return Response.json(products.map(({ brandId, genericId, ...p }) => p));
  } catch (error) {
    console.error("Failed to fetch products:", error);
    return Response.json(
      { error: "Failed to fetch products" },
      { status: 500 }
    );
  }
}
