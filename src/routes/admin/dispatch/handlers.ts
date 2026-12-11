import { getServerSession } from '../../../lib/context';
import { prisma } from "../../../lib/prisma";

export async function POST() {
  try {
    const session = await getServerSession();
    if (!session?.user || session.user.role !== "ADMIN") {
      return Response.json({ error: "Unauthorized" }, { status: 401 });
    }

    const result = await prisma.$transaction(async (tx) => {
      // 1) Processing orders saved without a delivery code get the customer's current code.
      await tx.$executeRaw`
        UPDATE "Order" o SET "deliveryCodeId" = u."deliveryCodeId"
        FROM "User" u
        WHERE o."userId" = u.id AND o.status = 'PROCESSING'
          AND o."deliveryCodeId" IS NULL AND u."deliveryCodeId" IS NOT NULL`;

      // 2) Ship every processing order that now has a delivery code.
      const shipped = await tx.order.updateMany({
        where: { status: "PROCESSING", deliveryCodeId: { not: null } },
        data: { status: "SHIPPED" },
      });

      // 3) Orders that still cannot ship: the customer has no delivery code yet.
      const skipped = await tx.order.findMany({
        where: { status: "PROCESSING", deliveryCodeId: null },
        select: { invoiceNo: true, customerName: true, customerShopName: true, customerPhone: true },
        orderBy: { invoiceNo: "asc" },
      });
      return { count: shipped.count, skipped };
    });

    return Response.json({
      message: "Orders dispatched",
      count: result.count,
      skipped: result.skipped,
    });
  } catch (error) {
    console.error("Dispatch error:", error);
    return Response.json(
      { error: "Failed to dispatch orders" },
      { status: 500 }
    );
  }
}
