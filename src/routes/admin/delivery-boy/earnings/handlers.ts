import { getServerSession } from '../../../../lib/context';
import { dhakaMonthKey, dhakaMonthRange } from "../../../../lib/dhaka-time";
import { prisma } from "../../../../lib/prisma";

export async function GET(req: Request) {
  const session = await getServerSession();
  if (!session || session.user.role !== "ADMIN") {
    return Response.json({ error: "Unauthorized" }, { status: 401 });
  }

  const { searchParams } = new URL(req.url);
  let month = searchParams.get("month");
  // months are Dhaka calendar months (the server may run in UTC, e.g. on Vercel)
  if (!month) month = dhakaMonthKey(new Date());
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(month)) return Response.json({ error: "Month must look like 2026-12" }, { status: 400 });
  const range = dhakaMonthRange(month);
  const startDate = range.start;
  const endDate = new Date(range.end.getTime() - 1);

  const deliveryBoys = await prisma.user.findMany({
    where: { role: "DELIVERY_BOY" },
    include: { deliveryCode: true },
    orderBy: { name: "asc" },
  });

  const results = [];

  for (const boy of deliveryBoys) {
    if (!boy.deliveryCodeId) {
      results.push({
        userId: boy.id,
        name: boy.name,
        vehicle: boy.vehicle || "—",
        deliveryCode: null,
        totalDeliveredValue: 0,
        deliveryCount: 0,
        perDeliveryBonus: 0,
        baseSalary: 6000,
        thresholdBonus: 0,
        totalEarnings: 6000,
      });
      continue;
    }

    const orders = await prisma.order.findMany({
      where: {
        deliveryCodeId: boy.deliveryCodeId,
        status: "DELIVERED",
        orderDate: {
          gte: startDate,
          lte: endDate,
        },
      },
      include: {
        items: {
          where: { returnedQuantity: { gt: 0 } },
          select: { returnedQuantity: true, price: true },
        },
      },
    });

    let totalDeliveredValue = 0;
    const deliveryCount = orders.length;

    for (const order of orders) {
      // totalAmount is already what the customer pays (returns, missing and offer taken out)
      totalDeliveredValue += order.totalAmount;
    }

    // 🔁 Fixed: case‑insensitive vehicle check
    let perDeliveryRate = 0;
    const vehicle = boy.vehicle?.toLowerCase();
    if (vehicle === "bike") perDeliveryRate = 10;
    else if (vehicle === "cycle") perDeliveryRate = 5;

    const perDeliveryBonus = deliveryCount * perDeliveryRate;
    const thresholdBonus = totalDeliveredValue >= 1_200_000 ? 1000 : 0;
    const totalEarnings = 6000 + perDeliveryBonus + thresholdBonus;

    results.push({
      userId: boy.id,
      name: boy.name,
      vehicle: boy.vehicle || "—",
      deliveryCode: boy.deliveryCode?.code || "—",
      totalDeliveredValue,
      deliveryCount,
      perDeliveryBonus,
      baseSalary: 6000,
      thresholdBonus,
      totalEarnings,
    });
  }

  return Response.json({ results, month });
}
