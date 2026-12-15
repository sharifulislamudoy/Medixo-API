import { prisma } from '../../../lib/prisma';

export async function GET(req: Request) {
  const searchParams = new URL(req.url).searchParams;
  const query = searchParams.get('search');

  if (!query) {
    return Response.json({ products: [] });
  }

  try {
    const products = await prisma.product.findMany({
      where: {
        OR: [
          { name: { contains: query, mode: 'insensitive' } },
          { sku: { contains: query, mode: 'insensitive' } },
        ],
        status: true,
        availability: true,
        sellPrice: { gt: 0 },
      },
      take: 10,
      select: {
        id: true,
        name: true,
        image: true,
        sku: true,
        sellPrice: true,
      },
    });

    return Response.json({ products });
  } catch (error) {
    console.error('Product search error:', error);
    return Response.json({ error: 'Internal server error' }, { status: 500 });
  }
}
