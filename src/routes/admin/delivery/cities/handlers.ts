import { prisma } from "../../../../lib/prisma";
import { getServerSession } from '../../../../lib/context';

// GET all cities
export async function GET() {
  const session = await getServerSession();
  if (!session || session.user.role !== "ADMIN") {
    return Response.json({ error: "Unauthorized" }, { status: 401 });
  }

  const cities = await prisma.city.findMany({
    orderBy: { createdAt: "desc" },
    include: { zones: true }, // optional, you may want to include zones
  });
  return Response.json(cities);
}

// CREATE a city
export async function POST(req: Request) {
  const session = await getServerSession();
  if (!session || session.user.role !== "ADMIN") {
    return Response.json({ error: "Unauthorized" }, { status: 401 });
  }

  const { name, code } = await req.json();
  if (!name || !code) {
    return Response.json(
      { error: "Name and code are required" },
      { status: 400 }
    );
  }

  // Check if code already exists
  const existing = await prisma.city.findUnique({ where: { code } });
  if (existing) {
    return Response.json(
      { error: "City code must be unique" },
      { status: 400 }
    );
  }

  const city = await prisma.city.create({
    data: { name, code },
  });

  return Response.json(city);
}
