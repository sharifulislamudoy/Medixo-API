import { prisma } from "../../../../lib/prisma";
import { correctMessage, withdrawMessage } from "../../../../lib/customer-messages";
import { announcePromotion, promotionMessage } from "../../../../lib/offer-messages";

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

  const before = await prisma.promotionModal.findUnique({ where: { id }, select: { isVisible: true } });
  if (!before) return Response.json({ error: "Not found" }, { status: 404 });

  const updated = await prisma.promotionModal.update({
    where: { id },
    data: {
      title,
      imageUrl,
      hyperlink,
      isVisible,
    },
  });

  // hidden → visible: customers are told (only the first time)
  let phones: number | null = null;
  if (updated.isVisible && !before.isVisible) phones = await announcePromotion(updated);
  else if (!updated.isVisible && before.isVisible) await withdrawMessage("PROMOTION", id);
  else await correctMessage(promotionMessage(updated));

  return Response.json({ ...updated, phones });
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

  await withdrawMessage("PROMOTION", id);

  return Response.json({ message: "Deleted" });
}
