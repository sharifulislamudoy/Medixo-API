// app/api/brands/route.ts

import { prisma } from "../../lib/prisma";

export async function GET() {
  const brands = await prisma.brand.findMany({
    orderBy: { name: "asc" },
    select: { name: true },
  });
  return Response.json(brands.map(b => b.name));
}
