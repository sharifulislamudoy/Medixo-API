// lib/sku.ts
import { prisma } from "./prisma";

// SKU is a plain zero-padded number: "0001", "0002", ...
// Older SKUs like "SKU-0001" are still read so numbering continues after them.
export function skuNumber(sku: string): number {
  const match = sku.match(/^(?:SKU-)?(\d+)$/);
  return match ? parseInt(match[1], 10) : 0;
}

export function formatSku(num: number): string {
  return String(num).padStart(4, "0");
}

export async function generateNextSKU(): Promise<string> {
  const products = await prisma.product.findMany({ select: { sku: true } });
  const used = new Set(products.map((p) => p.sku));
  let next = products.reduce((max, p) => Math.max(max, skuNumber(p.sku)), 0) + 1;
  while (used.has(formatSku(next))) next++;
  return formatSku(next);
}
