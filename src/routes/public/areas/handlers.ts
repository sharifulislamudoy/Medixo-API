import { prisma } from "../../../lib/prisma";

export async function GET(req: Request) {
  const { searchParams } = new URL(req.url);
  const zoneId = searchParams.get("zoneId");

  if (!zoneId) {
    return Response.json(
      { error: "zoneId is required" },
      { status: 400 }
    );
  }

  try {
    const areas = await prisma.area.findMany({
      where: { zoneId },
      orderBy: { name: "asc" },
      select: { id: true, name: true, code: true, trCode: true },
    });
    return Response.json(areas);
  } catch (error) {
    return Response.json(
      { error: "Failed to fetch areas" },
      { status: 500 }
    );
  }
}
