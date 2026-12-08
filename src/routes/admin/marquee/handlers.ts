import { prisma } from "../../../lib/prisma";
import { getServerSession } from '../../../lib/context';

// GET all marquees (Admin only)
export async function GET() {
  const session = await getServerSession();

  if (!session || session.user.role !== "ADMIN") {
    return Response.json({ error: "Unauthorized" }, { status: 401 });
  }

  const marquees = await prisma.marquee.findMany({
    orderBy: { createdAt: "desc" },
  });

  return Response.json(marquees);
}

// POST create marquee
export async function POST(req: Request) {
  const session = await getServerSession();

  if (!session || session.user.role !== "ADMIN") {
    return Response.json({ error: "Unauthorized" }, { status: 401 });
  }

  const body = await req.json();
  const { text, isVisible } = body;

  if (!text) {
    return Response.json({ error: "Text is required" }, { status: 400 });
  }

  const marquee = await prisma.marquee.create({
    data: {
      text,
      isVisible: isVisible ?? true,
    },
  });

  return Response.json(marquee);
}
