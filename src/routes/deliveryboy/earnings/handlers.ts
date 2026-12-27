import { getServerSession } from "../../../lib/context";
import { dhakaMonthKey } from "../../../lib/dhaka-time";
import { monthEarnings } from "../../../lib/rider-pay";

export async function GET(req: Request) {
  const session = await getServerSession();
  if (!session) return Response.json({ error: "Unauthorized" }, { status: 401 });
  const month = new URL(req.url).searchParams.get("month") || dhakaMonthKey(new Date());
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(month)) return Response.json({ error: "Month must look like 2026-12" }, { status: 400 });
  const [mine] = await monthEarnings(month, session.user.id);
  return Response.json({ month, ...mine });
}
