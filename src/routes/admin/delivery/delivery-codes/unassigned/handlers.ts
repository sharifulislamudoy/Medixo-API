import { prisma } from "../../../../../lib/prisma";
import { getServerSession } from '../../../../../lib/context';

export async function GET() {
  const session = await getServerSession();
  if (!session || session.user.role !== "ADMIN") {
    return Response.json({ error: "Unauthorized" }, { status: 401 });
  }

  try {
    // Find delivery codes that are not assigned to any user
    const codes = await prisma.deliveryCode.findMany({
      where: {
        users: {
          none: {}, // no users linked
        },
      },
      include: {
        areas: {
          include: {
            zone: {
              include: { city: true },
            },
          },
        },
      },
      orderBy: { code: "asc" },
    });

    return Response.json(codes);
  } catch (error) {
    return Response.json(
      { error: "Failed to fetch delivery codes" },
      { status: 500 }
    );
  }
}
