import { prisma } from '../../../lib/prisma';

export async function GET(request: Request) {
  const { searchParams } = new URL(request.url);
  const q = searchParams.get('q') || '';

  try {
    const suppliers = await prisma.vendor.findMany({
      where: {
        OR: [
          { name: { contains: q, mode: 'insensitive' } },
          { email: { contains: q, mode: 'insensitive' } },
          { shopName: { contains: q, mode: 'insensitive' } },
        ],
      },
      select: {
        id: true,
        name: true,
        email: true,
        phone: true,
        bidEmail: true, address: true, bankName: true, accountName: true, accountNumber: true,
        shopName: true,
      },
      orderBy: { name: 'asc' },
      
    });

    return Response.json({ suppliers });
  } catch (error) {
    console.error(error);
    return Response.json({ error: 'Failed to fetch suppliers' }, { status: 500 });
  }
}
