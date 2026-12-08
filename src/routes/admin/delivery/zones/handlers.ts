import { prisma } from "../../../../lib/prisma";
import { getServerSession } from '../../../../lib/context';

export async function GET() {
  const session = await getServerSession();
  if (!session || session.user.role !== "ADMIN") {
    return Response.json({ error: "Unauthorized" }, { status: 401 });
  }

  const zones = await prisma.zone.findMany({
    orderBy: { createdAt: "desc" },
    include: { city: true, areas: true },
  });
  return Response.json(zones);
}

export async function POST(req: Request) {
  const session = await getServerSession();
  if (!session || session.user.role !== "ADMIN") {
    return Response.json({ error: "Unauthorized" }, { status: 401 });
  }

  const { name, code, cityId } = await req.json();
  if (!name || !code || !cityId) {
    return Response.json(
      { error: "Name, code, and cityId are required" },
      { status: 400 }
    );
  }

  // Check uniqueness of code within the same city
  const existing = await prisma.zone.findFirst({
    where: { cityId, code },
  });
  if (existing) {
    return Response.json(
      { error: "Zone code must be unique within the same city" },
      { status: 400 }
    );
  }

  const zone = await prisma.zone.create({
    data: { name, code, cityId },
  });

  return Response.json(zone);
}
