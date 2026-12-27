import { getServerSession } from '../../../lib/context';
import { prisma } from "../../../lib/prisma";
import { syncOrderStock } from "../../../lib/invoice";
import { getAppSettings, releasePersonalOffers } from "../../../lib/offers";
import { findSmallOrders } from "../../../lib/order-checks";
import { readRun, runWhere } from "../../../lib/delivery-slot";

/**
 * POST admin/dispatch {slot, day} — PROCESSING → SHIPPED, to each delivery man by route.
 * One delivery at a time: slot "MORNING" or "EVENING", day "2026-12-27". Ships that slot's orders up to that day,
 * and orders without a slot (placed before slots existed). See lib/delivery-slot.ts.
 *   {check: true}                        only lists the orders below the minimum delivery amount (Admin > Settings)
 *   {shipSmall: [ids], cancelSmall: [ids]} dispatches: every ready order + the small ones the admin approved.
 *                                         Small orders in neither list stay in PROCESSING (more may be added later).
 */
export async function POST(req: Request) {
  try {
    const session = await getServerSession();
    if (!session?.user || session.user.role !== "ADMIN") {
      return Response.json({ error: "Unauthorized" }, { status: 401 });
    }
    const body = await req.json().catch(() => ({}));
    const run = readRun(body);
    if (!run?.slot) return Response.json({ error: "Choose Morning or Evening. If you do not see the choice, refresh the page." }, { status: 400 });
    const inRun = runWhere(run);
    const ids = (v: unknown) => (Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : []);
    const shipSmall = ids(body?.shipSmall);
    const cancelSmall = ids(body?.cancelSmall);
    const settings = await getAppSettings(prisma);
    const min = settings.minDeliveryAmount;

    const result = await prisma.$transaction(async (tx) => {
      // 1) Processing orders saved without a delivery code get the customer's current code.
      await tx.$executeRaw`
        UPDATE "Order" o SET "deliveryCodeId" = u."deliveryCodeId"
        FROM "User" u
        WHERE o."userId" = u.id AND o.status = 'PROCESSING'
          AND o."deliveryCodeId" IS NULL AND u."deliveryCodeId" IS NOT NULL`;

      const small = await findSmallOrders(tx, min, run);
      if (body?.check === true) return { check: true as const, small };
      const smallIds = new Set(small.map((o) => o.id));

      // 2) Small orders the admin cancelled (after calling the shop)
      const cancelled: string[] = [];
      for (const id of cancelSmall.filter((x) => smallIds.has(x))) {
        const o = await tx.order.findUniqueOrThrow({ where: { id }, include: { items: true } });
        const note = `Below the minimum delivery amount (৳${min})`;
        await tx.order.update({ where: { id }, data: { status: "CANCELLED", statusNote: note } });
        await releasePersonalOffers(tx, o);
        await syncOrderStock(tx, o, { status: o.status, lines: o.items }, { status: "CANCELLED", lines: o.items }, `Cancelled: ${note}`);
        cancelled.push(o.invoiceNo);
      }
      // 3) Small orders the admin approved: remembered, so they are not asked about again
      const approve = shipSmall.filter((x) => smallIds.has(x) && !cancelSmall.includes(x));
      if (approve.length) await tx.order.updateMany({ where: { id: { in: approve } }, data: { smallOrderApproved: true } });

      // 4) Ship every ready order of this delivery except the small ones still waiting
      const held = small.filter((o) => !approve.includes(o.id) && !cancelSmall.includes(o.id));
      const shipped = await tx.order.updateMany({
        where: { status: "PROCESSING", deliveryCodeId: { not: null }, id: { notIn: held.map((o) => o.id) }, ...inRun },
        data: { status: "SHIPPED" },
      });

      // 5) Orders that still cannot ship: the customer has no delivery code yet.
      const skipped = await tx.order.findMany({
        where: { status: "PROCESSING", deliveryCodeId: null, ...inRun },
        select: { invoiceNo: true, customerName: true, customerShopName: true, customerPhone: true },
        orderBy: { invoiceNo: "asc" },
      });
      return { check: false as const, count: shipped.count, skipped, held, cancelled };
    });

    if (result.check) return Response.json({ minDeliveryAmount: min, small: result.small });
    return Response.json({
      message: "Orders dispatched",
      count: result.count,
      skipped: result.skipped,
      held: result.held,
      cancelled: result.cancelled,
      minDeliveryAmount: min,
    });
  } catch (error) {
    console.error("Dispatch error:", error);
    return Response.json(
      { error: "Failed to dispatch orders" },
      { status: 500 }
    );
  }
}
