import { getServerSession } from "../../../../lib/context";
import { dhakaMonthKey } from "../../../../lib/dhaka-time";
import { prisma } from "../../../../lib/prisma";
import { monthEarnings } from "../../../../lib/rider-pay";

const isMonth = (v: unknown): v is string => typeof v === "string" && /^\d{4}-(0[1-9]|1[0-2])$/.test(v);

export async function GET(req: Request) {
  const month = new URL(req.url).searchParams.get("month") || dhakaMonthKey(new Date());
  if (!isMonth(month)) return Response.json({ error: "Month must look like 2026-12" }, { status: 400 });
  return Response.json({ results: await monthEarnings(month), month });
}

/** PUT {riderId, month, target, percent}: counts from that month until the next change */
export async function PUT(req: Request) {
  const b = await req.json();
  const bad = (error: string) => Response.json({ error }, { status: 400 });
  if (!isMonth(b?.month)) return bad("Month must look like 2026-12");
  const { month, target, percent } = b;
  if (typeof target !== "number" || !Number.isFinite(target) || target < 0 || target > 1e9) return bad("Target must be 0 or more.");
  if (typeof percent !== "number" || !Number.isFinite(percent) || percent < 0 || percent > 100) return bad("Percentage must be from 0 to 100.");
  const rider = typeof b.riderId === "string" ? await prisma.user.findUnique({ where: { id: b.riderId }, select: { role: true } }) : null;
  if (rider?.role !== "DELIVERY_BOY") return Response.json({ error: "Delivery man not found." }, { status: 404 });
  const data = {
    target: Math.round(target * 100) / 100,
    percent: Math.round(percent * 1000) / 1000,
    updatedById: (await getServerSession())!.user.id,
  };
  await prisma.deliveryPay.upsert({
    where: { riderId_month: { riderId: b.riderId, month } },
    update: data,
    create: { riderId: b.riderId, month, ...data },
  });
  return Response.json({ ok: true });
}
