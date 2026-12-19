import { getServerSession } from '../../../lib/context';
import { prisma } from '../../../lib/prisma';


export async function GET() {
  const session = await getServerSession();
  if (!session?.user?.id) {
    return Response.json({ error: 'Unauthorized' }, { status: 401 });
  }

  const orders = await prisma.order.findMany({
    where: { userId: session.user.id },
    orderBy: { orderDate: 'desc' },
    select: {
      id: true,
      invoiceNo: true,
      orderDate: true,
      totalAmount: true,
      status: true,
      // why it was cancelled or changed (e.g. "Duplicate order")
      statusNote: true,
    },
  });

  return Response.json({ orders });
}
