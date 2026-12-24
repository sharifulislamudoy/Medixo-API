import { normalizeBdPhone } from "../../../../../lib/phone";
import { getServerSession } from '../../../../../lib/context';
import { prisma } from '../../../../../lib/prisma';

export async function GET(
  req: Request,
  { params }: { params: Promise<{ phone: string }> }
) {
  try {
    const session = await getServerSession();
    if (!session?.user || session.user.role !== 'ADMIN') {
      return Response.json({ error: 'Unauthorized' }, { status: 401 });
    }

    const { phone: raw } = await params;
    // the number in the link may be typed as +880…, with spaces, etc.
    const phone = normalizeBdPhone(decodeURIComponent(raw)) ?? decodeURIComponent(raw);

    // Get all orders for this phone number
    const orders = await prisma.order.findMany({
      where: { customerPhone: phone },
      orderBy: { orderDate: 'desc' },
      select: {
        id: true,
        invoiceNo: true,
        orderDate: true,
        totalAmount: true,
        paymentStatus: true,
        status: true,
      },
    });

    // Also get the latest customer info from the most recent order (or first)
    const customerInfo = await prisma.order.findFirst({
      where: { customerPhone: phone },
      select: {
        customerName: true,
        customerShopName: true,
        customerAddress: true,
        customerPhone: true,
      },
      orderBy: { orderDate: 'desc' },
    });

    return Response.json({
      customer: customerInfo,
      orders,
    });
  } catch (error) {
    console.error('Error fetching customer orders:', error);
    return Response.json({ error: 'Internal server error' }, { status: 500 });
  }
}
