import { prisma } from "../../../../lib/prisma";
import { getServerSession } from '../../../../lib/context';

export async function GET() {
  const session = await getServerSession();
  if (!session || session.user.role !== "ADMIN") {
    return Response.json({ error: "Unauthorized" }, { status: 401 });
  }

  try {
    const boys = await prisma.user.findMany({
      where: { role: "DELIVERY_BOY" },
      select: {
        id: true,
        name: true,
        deliveryCode: {
          select: {
            id: true,
            code: true,
          },
        },
      },
      orderBy: { name: "asc" },
    });

    return Response.json(boys);
  } catch (error) {
    return Response.json(
      { error: "Failed to fetch delivery boys" },
      { status: 500 }
    );
  }
}
