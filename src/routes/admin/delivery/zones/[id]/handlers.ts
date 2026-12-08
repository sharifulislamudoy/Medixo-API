import { prisma } from "../../../../../lib/prisma";
import { getServerSession } from '../../../../../lib/context';

export async function PUT(
  req: Request,
  context: { params: Promise<{ id: string }> }
) {
  const session = await getServerSession();
  if (!session || session.user.role !== "ADMIN") {
    return Response.json({ error: "Unauthorized" }, { status: 401 });
  }

  const { id } = await context.params;
  const { name, code, cityId } = await req.json();

  if (!name || !code || !cityId) {
    return Response.json(
      { error: "Name, code, and cityId are required" },
      { status: 400 }
    );
  }

  // Check uniqueness (excluding current zone)
  const existing = await prisma.zone.findFirst({
    where: { cityId, code, NOT: { id } },
  });
  if (existing) {
    return Response.json(
      { error: "Zone code must be unique within the same city" },
      { status: 400 }
    );
  }

  const updated = await prisma.zone.update({
    where: { id },
    data: { name, code, cityId },
  });

  return Response.json(updated);
}

export async function DELETE(
  req: Request,
  context: { params: Promise<{ id: string }> }
) {
  const session = await getServerSession();
  if (!session || session.user.role !== "ADMIN") {
    return Response.json({ error: "Unauthorized" }, { status: 401 });
  }

  const { id } = await context.params;
  await prisma.zone.delete({ where: { id } });
  return Response.json({ message: "Deleted" });
}
