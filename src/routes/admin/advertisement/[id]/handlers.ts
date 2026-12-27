// /app/api/admin/advertisement/[id]/route.ts
import { prisma } from "../../../../lib/prisma";
import { correctMessage, withdrawMessage } from "../../../../lib/customer-messages";
import { announceBanner, bannerMessage } from "../../../../lib/offer-messages";

import { getServerSession } from '../../../../lib/context';

function createSlug(title: string): string {
  return title
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "");
}

export async function PUT(
  req: Request,
  context: { params: Promise<{ id: string }> }
) {
  const session = await getServerSession();
  if (!session || session.user.role !== "ADMIN") {
    return Response.json({ error: "Unauthorized" }, { status: 401 });
  }

  const { id } = await context.params;
  const body = await req.json();
  const { title, imageUrl, category, hyperlink, isVisible, detailImage, description } = body;

  // Fetch the existing advertisement to compare
  const current = await prisma.advertisement.findUnique({ where: { id } });
  if (!current) return Response.json({ error: "Not found" }, { status: 404 });

  // Build the update payload dynamically – only set fields that are present in the body
  const data: any = {};

  if (title !== undefined) {
    data.title = title;
    // Regenerate slug only if the title has changed
    if (current.title !== title) {
      let slug = createSlug(title);
      // Avoid duplicate slug
      const duplicate = await prisma.advertisement.findFirst({
        where: { slug, id: { not: id } },
      });
      if (duplicate) {
        slug = `${slug}-${Math.random().toString(36).substring(2, 7)}`;
      }
      data.slug = slug;
    }
  }

  if (imageUrl !== undefined) {
    data.imageUrl = imageUrl;
  }

  if (category !== undefined) {
    data.category = category;
    // When category changes, manage optional fields accordingly
    if (category === "ANNOUNCEMENT") {
      if (detailImage !== undefined) data.detailImage = detailImage;
      if (description !== undefined) data.description = description;
      // If category becomes ANNOUNCEMENT, clear hyperlink
      if (current.category !== "ANNOUNCEMENT") {
        data.hyperlink = null;
      }
    } else {
      // If category becomes PRODUCT (or other), clear announcement-specific fields
      data.detailImage = null;
      data.description = null;
      if (hyperlink !== undefined) data.hyperlink = hyperlink;
    }
  } else {
    // Even if category not changed, allow updating optional fields
    if (detailImage !== undefined) data.detailImage = detailImage;
    if (description !== undefined) data.description = description;
    if (hyperlink !== undefined) data.hyperlink = hyperlink;
  }

  if (isVisible !== undefined) {
    data.isVisible = isVisible;
  }

  const updated = await prisma.advertisement.update({
    where: { id },
    data,
  });

  // hidden → visible: customers are told (only the first time)
  let phones: number | null = null;
  if (updated.isVisible && !current.isVisible) phones = await announceBanner(updated);
  else if (!updated.isVisible && current.isVisible) await withdrawMessage("BANNER", id);
  else await correctMessage(bannerMessage(updated));

  return Response.json({ ...updated, phones });
}

export async function DELETE(
  req: Request,
  context: { params: Promise<{ id: string }> }
) {
  const session = await getServerSession();
  if (!session || session.user.role !== "ADMIN") {
    return Response.json({ error: "Unauthorized" }, { status: 401 });
  }
  const { id } = await context.params;
  await prisma.advertisement.delete({ where: { id } });
  await withdrawMessage("BANNER", id);
  return Response.json({ message: "Deleted" });
}
