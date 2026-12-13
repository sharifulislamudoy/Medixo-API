import { prisma } from "../../../../../lib/prisma";

const PAGE_SIZE = 25;

// GET /api/admin/products/:id/stock-history?page=1
// Newest first, like the stock history table in the admin panel.
export async function GET(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const url = new URL(req.url);
  const page = Math.max(1, parseInt(url.searchParams.get("page") || "1", 10) || 1);

  const product = await prisma.product.findUnique({
    where: { id },
    select: {
      id: true,
      name: true,
      sku: true,
      image: true,
      mrp: true,
      sellPrice: true,
      brand: { select: { name: true } },
      stock: { select: { quantity: true } },
    },
  });
  if (!product) return Response.json({ error: "Product not found" }, { status: 404 });

  const [total, movements, sums] = await Promise.all([
    prisma.stockMovement.count({ where: { productId: id } }),
    prisma.stockMovement.findMany({
      where: { productId: id },
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      skip: (page - 1) * PAGE_SIZE,
      take: PAGE_SIZE,
    }),
    prisma.stockMovement.groupBy({ by: ["type"], where: { productId: id }, _sum: { change: true } }),
  ]);

  const sumOf = (...types: string[]) =>
    sums.filter((s) => types.includes(s.type)).reduce((n, s) => n + (s._sum.change ?? 0), 0);

  return Response.json({
    product: { ...product, stock: product.stock?.quantity ?? 0 },
    summary: {
      purchased: sumOf("PURCHASE", "PURCHASE_EDIT", "PURCHASE_DELETE", "SUPPLIER_RECEIVE"),
      sold: -sumOf("SELL", "SELL_EDIT", "SELL_CANCEL"),
      returned: sumOf("SELL_RETURN", "MISSING"),
      adjusted: sumOf("OPENING", "ADJUSTMENT"),
    },
    movements,
    total,
    page,
    totalPages: Math.max(1, Math.ceil(total / PAGE_SIZE)),
  });
}
