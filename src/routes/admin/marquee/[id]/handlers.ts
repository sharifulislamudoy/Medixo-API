import { prisma } from "../../../../lib/prisma";

import { getServerSession } from '../../../../lib/context';

export async function PUT(
  req: Request,
  context: { params: Promise<{ id: string }> }
) {
  const session = await getServerSession();

  if (!session || session.user.role !== "ADMIN") {
    return Response.json({ error: "Unauthorized" }, { status: 401 });
  }

  const { id } = await context.params;
  const body = await req.json();
  const { text, isVisible } = body;

  if (!text) {
    return Response.json({ error: "Text is required" }, { status: 400 });
  }

  const updated = await prisma.marquee.update({
    where: { id },
    data: { text, isVisible },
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

  await prisma.marquee.delete({
    where: { id },
  });

  return Response.json({ message: "Deleted" });
}
