import { prisma } from "../../../../lib/prisma";
import { setStock } from "../../../../lib/stock";

import { getServerSession } from '../../../../lib/context';
import { slugify, generateUniqueSlug } from "../../../../lib/slugify";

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
  const {
    name,
    category,
    mrp,
    genericName,
    brandName,
    image,
    costPrice,
    profitMargin,
    costMargin,         // shown as "Purchase Discount (%)" in the admin panel
    status,
    availability,
    stock,
  } = body;

  let genericId = undefined;
  if (genericName !== undefined) {
    if (genericName) {
      const generic = await prisma.generic.upsert({
        where: { name: genericName },
        update: {},
        create: { name: genericName },
      });
      genericId = generic.id;
    } else {
      genericId = null;
    }
  }

  let brandId = undefined;
  if (brandName !== undefined) {
    if (brandName) {
      const brand = await prisma.brand.upsert({
        where: { name: brandName },
        update: {},
        create: { name: brandName },
      });
      brandId = brand.id;
    } else {
      brandId = null;
    }
  }

  const updated = await prisma.$transaction(async (tx) => {
    const currentProduct = await tx.product.findUnique({ where: { id } });
    if (!currentProduct) throw new Error("Product not found");

    let slug = currentProduct.slug;
    if (name && name !== currentProduct.name) {
      const baseSlug = slugify(name);
      slug = await generateUniqueSlug(baseSlug, tx, id);
    }

    const finalCost = costPrice !== undefined ? parseFloat(costPrice) : currentProduct.costPrice;
    const finalMargin = profitMargin !== undefined ? parseFloat(profitMargin) : currentProduct.profitMargin;
    // Cost 0 means "cost not known yet" (e.g. imported from Excel) -> keep the current sell price instead of making it 0.
    const computedSellPrice = finalCost > 0 ? finalCost * (1 + finalMargin / 100) : currentProduct.sellPrice;

    const product = await tx.product.update({
      where: { id },
      data: {
        name,
        slug,
        category,
        mrp: mrp ? parseFloat(mrp) : undefined,
        genericId,
        brandId,
        image,
        costPrice: costPrice !== undefined ? parseFloat(costPrice) : undefined,
        profitMargin: profitMargin !== undefined ? parseFloat(profitMargin) : undefined,
        costMargin: costMargin !== undefined ? parseFloat(costMargin) : undefined,  // 👈 update
        sellPrice: computedSellPrice,
        status: status !== undefined ? status : undefined,
        availability: availability !== undefined ? availability : undefined,
      },
      include: { generic: true, brand: true },
    });

    if (stock !== undefined && stock !== "" && !Number.isNaN(parseInt(stock, 10))) {
      // Records the difference in stock history as a manual adjustment
      await setStock(tx, id, parseInt(stock, 10), "Edited in product form");
    }

    return product;
  });

  const stockRecord = await prisma.stock.findUnique({ where: { productId: id } });
  return Response.json({ ...updated, stock: stockRecord?.quantity ?? 0 });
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
  await prisma.product.delete({ where: { id } });
  return Response.json({ message: "Deleted" });
}
