import { prisma } from "../../../../../lib/prisma";
import { getServerSession } from '../../../../../lib/context';

export async function GET() {
  const session = await getServerSession();
  if (!session || session.user.role !== "ADMIN") {
    return Response.json({ error: "Unauthorized" }, { status: 401 });
  }

  try {
    const areas = await prisma.area.findMany({
      where: { deliveryCodeId: null },
      orderBy: { name: "asc" },
      include: {
        zone: {
          include: { city: true },
        },
      },
    });
    return Response.json(areas);
  } catch (error) {
    return Response.json(
      { error: "Failed to fetch unassigned areas" },
      { status: 500 }
    );
  }
}
