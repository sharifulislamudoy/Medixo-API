// app/api/admin/procurement/bulk/route.ts
// Builds the procurement list for the selected orders (one session).

import { prisma } from '../../../../lib/prisma';
import { defaultRequired, needsByProduct } from '../../../../lib/procurement-math';

export async function POST(request: Request) {
  try {
    const { orderIds } = await request.json();
    if (!orderIds || !Array.isArray(orderIds) || orderIds.length === 0) {
      return Response.json({ error: 'No order IDs provided' }, { status: 400 });
    }

    const orders = await prisma.order.findMany({
      where: { id: { in: orderIds } },
      include: {
        items: {
          include: {
            product: { include: { stock: true, brand: true } },
          },
        },
      },
    });

    const productInfo = new Map(orders.flatMap((o) => o.items.map((i) => [i.productId, i.product] as const)));
    const needs = needsByProduct(orders, (pid) => productInfo.get(pid)?.costPrice ?? null);

    const products = [...needs.entries()].map(([productId, need]) => {
      const prod = productInfo.get(productId)!;
      const currentStock = prod.stock?.quantity ?? 0;
      return {
        productId,
        productName: prod.name,
        productImage: prod.image,
        sku: prod.sku,
        brandName: prod.brand?.name || null,
        mrp: prod.mrp,
        // Opening (ceiling) rate for suppliers: today's cost, never above what customers pay
        costPrice:
          need.breakEvenPrice != null ? Math.min(prod.costPrice, need.breakEvenPrice) : prod.costPrice,
        sellPrice: prod.sellPrice,
        currentStock,
        orderQuantity: need.orderQuantity,
        breakEvenPrice: need.breakEvenPrice,
        expectedCost: need.expectedCost,
        // Default: what the orders need minus boxes already in stock (editable)
        requiredQuantity: defaultRequired(need.orderQuantity, currentStock),
        bidding: false,
      };
    });

    return Response.json({ products });
  } catch (error) {
    console.error('Bulk procurement error:', error);
    return Response.json({ error: 'Internal server error' }, { status: 500 });
  }
}
