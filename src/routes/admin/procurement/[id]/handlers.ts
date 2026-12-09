import { prisma } from '../../../../lib/prisma';

export async function GET(
  request: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const { id } = await params; // ✅ Await the promise
    const procurement = await prisma.procurement.findUnique({
      where: { id },
      include: {
        items: {
          include: { product: true },
        },
      },
    });
    if (!procurement) {
      return Response.json({ error: 'Procurement not found' }, { status: 404 });
    }
    return Response.json({ procurement });
  } catch (error) {
    console.error(error);
    return Response.json({ error: 'Failed to fetch procurement' }, { status: 500 });
  }
}

export async function PUT(
  request: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const { id } = await params; // ✅ Await
    if (await prisma.procurement.count({where:{id,publicKey:{not:null}}}))
      return Response.json({error:"Published shortlist is locked. Use Close bidding on its detail page."},{status:409});
    const body = await request.json();
    const { items, notes, status } = body;

    await prisma.$transaction([
      prisma.procurementItem.deleteMany({ where: { procurementId: id } }),
      prisma.procurement.update({
        where: { id },
        data: {
          notes,
          status,
          items: {
            create: items.map((item: any) => ({
              productId: item.productId,
              orderQuantity: item.orderQuantity,
              mrp: item.mrp,
              costPrice: item.costPrice,
              sellPrice: item.sellPrice,
              requiredQuantity: item.requiredQuantity,
              bidding: item.bidding,
            })),
          },
        },
      }),
    ]);

    const updated = await prisma.procurement.findUnique({
      where: { id },
      include: { items: true },
    });
    return Response.json({ procurement: updated });
  } catch (error) {
    console.error(error);
    return Response.json({ error: 'Failed to update procurement' }, { status: 500 });
  }
}

export async function DELETE(
  request: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const { id } = await params; // ✅ Await
    if (await prisma.procurement.count({where:{id,publicKey:{not:null}}}))
      return Response.json({error:"Published shortlist is locked. Use Close bidding on its detail page."},{status:409});
    await prisma.procurement.delete({ where: { id } });
    return Response.json({ success: true });
  } catch (error) {
    return Response.json({ error: 'Failed to delete procurement' }, { status: 500 });
  }
}
