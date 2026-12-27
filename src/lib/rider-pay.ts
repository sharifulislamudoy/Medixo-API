// What a delivery man earns in a month:
//   base salary + threshold bonus, where
//   threshold bonus = delivery % × (delivered amount − target), only when he delivered more than the target.
// All sums are in whole paisa. Target and % are set per delivery man by the admin (DeliveryPay): a change
// counts from its month on, so a month that is already paid out never moves.
import { prisma } from "./prisma";
import { toPaisa, toTaka } from "./invoice";
import { dhakaMonthRange } from "./dhaka-time";
import { isMine } from "./rider-orders";

export const BASE_SALARY = 6000;
/** until the admin sets his own */
export const DEFAULT_PAY = { target: 1_500_000, percent: 1 };

export function calcPay(deliveredPaisa: number, target: number, percent: number) {
  const over = Math.max(0, deliveredPaisa - toPaisa(target));
  // % kept in thousandths (0.8 → 800), so the product stays a whole number until the one rounding
  const bonus = Math.round((over * Math.round(percent * 1000)) / 100_000);
  return {
    aboveTarget: toTaka(over),
    baseSalary: BASE_SALARY,
    thresholdBonus: toTaka(bonus),
    totalEarnings: toTaka(toPaisa(BASE_SALARY) + bonus),
  };
}

/** Earnings of every delivery man (or only one) in a Dhaka calendar month, by order date like his History page */
export async function monthEarnings(month: string, riderId?: string) {
  const { start, end } = dhakaMonthRange(month);
  const riders = await prisma.user.findMany({
    where: { role: "DELIVERY_BOY", id: riderId },
    orderBy: { name: "asc" },
    select: {
      id: true, name: true, vehicle: true, deliveryCodeId: true, deliveryCode: { select: { code: true } },
      // the setting in force: the latest one from this month or before
      deliveryPay: { where: { month: { lte: month } }, orderBy: { month: "desc" }, take: 1, select: { target: true, percent: true } },
    },
  });
  const orders = await prisma.order.findMany({
    where: { status: "DELIVERED", orderDate: { gte: start, lt: end } },
    // totalAmount is already what the customer pays (returns, missing and offer taken out)
    select: { totalAmount: true, deliveryCodeId: true, assignedRider: { select: { riderId: true } } },
  });
  return riders.map((r) => {
    const mine = orders.filter((o) => isMine(r, o));
    const delivered = mine.reduce((s, o) => s + toPaisa(o.totalAmount), 0);
    const { target, percent } = r.deliveryPay[0] ?? DEFAULT_PAY;
    return {
      userId: r.id,
      name: r.name,
      vehicle: r.vehicle,
      deliveryCode: r.deliveryCode?.code ?? null,
      target,
      percent,
      totalDeliveredValue: toTaka(delivered),
      deliveryCount: mine.length,
      ...calcPay(delivered, target, percent),
      // the apps before this change still read it
      perDeliveryBonus: 0,
    };
  });
}
