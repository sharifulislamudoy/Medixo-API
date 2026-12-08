// app/api/admin/home-sections/route.ts


import { prisma } from "../../../lib/prisma";
import { getServerSession } from '../../../lib/context';

// GET all sections (admin)
export async function GET() {
  const session = await getServerSession();
  if (!session || session.user.role !== "ADMIN") {
    return Response.json({ error: "Unauthorized" }, { status: 401 });
  }

  const sections = await prisma.homeSection.findMany({
    include: {
      products: {
        include: {
          product: {
            select: {
              id: true,
              name: true,
              image: true,
            },
          },
        },
        orderBy: { sortOrder: "asc" },
      },
    },
    orderBy: { createdAt: "desc" },
  });

  return Response.json(sections);
}

// POST create a new section
export async function POST(req: Request) {
  const session = await getServerSession();
  if (!session || session.user.role !== "ADMIN") {
    return Response.json({ error: "Unauthorized" }, { status: 401 });
  }

  const body = await req.json();
  const { title, description, isVisible, shuffleIntervalMinutes } = body;

  if (!title) {
    return Response.json({ error: "Title is required" }, { status: 400 });
  }

  const section = await prisma.homeSection.create({
    data: {
      title,
      description: description || null,
      isVisible: isVisible ?? true,
      shuffleIntervalMinutes: shuffleIntervalMinutes ?? 60,
    },
  });

  return Response.json(section, { status: 201 });
}
