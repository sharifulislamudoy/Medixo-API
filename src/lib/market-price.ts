// src/lib/market-price.ts
import { prisma } from "./prisma";

const DAY = 24 * 3600 * 1000;

/** Latest admin-entered market price per product, last 30 days (used as a price ceiling) */
export async function latestAdminMarketPrices() {
  const rows = await prisma.marketPrice.findMany({
    where: { source: "ADMIN", createdAt: { gte: new Date(Date.now() - 30 * DAY) } },
    orderBy: { createdAt: "desc" },
    select: { productId: true, price: true, createdAt: true, seller: true },
  });
  const m = new Map<string, (typeof rows)[number]>();
  for (const r of rows) if (!m.has(r.productId)) m.set(r.productId, r);
  return m;
}
