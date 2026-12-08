import { prisma } from "../../lib/prisma";


export async function GET() {
  const modal = await prisma.promotionModal.findFirst({
    where: { isVisible: true },
    orderBy: { createdAt: "desc" },
  });

  return Response.json(modal);
}
