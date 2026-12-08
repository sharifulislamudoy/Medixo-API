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
  const { title, imageUrl, hyperlink, isVisible } = body;

  // If updating visibility to true, ensure no other modal is visible
  if (isVisible === true) {
    const alreadyVisible = await prisma.promotionModal.findFirst({
      where: {
        isVisible: true,
        NOT: { id },
      },
    });

    if (alreadyVisible) {
      return Response.json(
        { error: "Another modal is already visible. Only one modal can be visible at a time." },
        { status: 400 }
      );
    }
  }

  const updated = await prisma.promotionModal.update({
    where: { id },
    data: {
      title,
      imageUrl,
      hyperlink,
      isVisible,
    },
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

  await prisma.promotionModal.delete({
    where: { id },
  });

  return Response.json({ message: "Deleted" });
}
