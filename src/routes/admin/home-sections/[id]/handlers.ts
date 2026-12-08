// app/api/admin/home-sections/[id]/route.ts


import { prisma } from "../../../../lib/prisma";
import { getServerSession } from '../../../../lib/context';

// ✅ GET – fetch a single section with its products
export async function GET(
  req: Request,
  { params }: { params: Promise<{ id: string }> }  // params is now a Promise
) {
  const session = await getServerSession();
  if (!session || session.user.role !== "ADMIN") {
    return Response.json({ error: "Unauthorized" }, { status: 401 });
  }

  const { id } = await params;   // ✅ await params

  const section = await prisma.homeSection.findUnique({
    where: { id },
    include: {
      products: {
        select: {
          id: true,
          productId: true,
          sortOrder: true,
        },
        orderBy: { sortOrder: "asc" },
      },
    },
  });

  if (!section) {
    return Response.json({ error: "Section not found" }, { status: 404 });
  }

  return Response.json(section);
}

// PUT – update section details
export async function PUT(
  req: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  const session = await getServerSession();
  if (!session || session.user.role !== "ADMIN") {
    return Response.json({ error: "Unauthorized" }, { status: 401 });
  }

  const { id } = await params;   // ✅ await params

  const body = await req.json();
  const { title, description, isVisible, shuffleIntervalMinutes } = body;

  const updated = await prisma.homeSection.update({
    where: { id },
    data: {
      title: title ?? undefined,
      description: description ?? undefined,
      isVisible: isVisible ?? undefined,
      shuffleIntervalMinutes: shuffleIntervalMinutes ?? undefined,
    },
  });

  return Response.json(updated);
}

// DELETE – remove a section
export async function DELETE(
  req: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  const session = await getServerSession();
  if (!session || session.user.role !== "ADMIN") {
    return Response.json({ error: "Unauthorized" }, { status: 401 });
  }

  const { id } = await params;   // ✅ await params

  await prisma.homeSection.delete({ where: { id } });
  return new Response(null, { status: 204 });
}
