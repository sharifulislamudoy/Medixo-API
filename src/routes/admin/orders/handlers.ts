import { getServerSession } from '../../../lib/context';
import { prisma } from '../../../lib/prisma';

export async function GET() {
  try {
    const session = await getServerSession();
    if (!session?.user || session.user.role !== 'ADMIN') {
      return Response.json({ error: 'Unauthorized' }, { status: 401 });
    }

    const orders = await prisma.order.findMany({
      orderBy: { orderDate: 'desc' },
      include: {
        items: {
          include: {
            product: {
              select: {
                id: true,
                name: true,
                image: true,
                sku: true,
              },
            },
          },
        },
        deliveryCode: {
          // 👈 include delivery code
          select: { code: true },
        },
      },
    });

    return Response.json({ orders });
  } catch (error) {
    console.error('Error fetching orders:', error);
    return Response.json({ error: 'Internal server error' }, { status: 500 });
  }
}
