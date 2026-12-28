import { prisma } from "../../../../lib/prisma";
import { setStock } from "../../../../lib/stock";
import { imageFieldsFor } from "../../../../lib/image-health";
import { hasPriceInput, PriceInputError, readPriceInput, setProductPrices } from "../../../../lib/price-set";
import { OrderLimitInputError, readOrderLimit } from "../../../../lib/order-limit";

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
    genericName,
    brandName,
    image,
    status,
    availability,
    stock,
  } = body;

  // MRP / cost / sell price: optional, saved with the same checks as Pricing (sell price never above MRP)
  let prices: ReturnType<typeof readPriceInput>;
  let orderLimit: number | undefined;
  try {
    prices = readPriceInput(body);
    orderLimit = readOrderLimit(body.orderLimit);
  } catch (e) {
    if (e instanceof PriceInputError || e instanceof OrderLimitInputError) return Response.json({ error: e.message }, { status: 400 });
    throw e;
  }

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

  let updated;
  try {
  updated = await prisma.$transaction(async (tx) => {
    const currentProduct = await tx.product.findUnique({ where: { id } });
    if (!currentProduct) throw new PriceInputError("Product not found.");

    let slug = currentProduct.slug;
    if (name && name !== currentProduct.name) {
      const baseSlug = slugify(name);
      slug = await generateUniqueSlug(baseSlug, tx, id);
    }

    const product = await tx.product.update({
      where: { id },
      data: {
        name,
        slug,
        category,
        genericId,
        brandId,
        image,
        // a new / changed photo is checked again
        ...(image !== undefined && image !== currentProduct.image ? imageFieldsFor(image) : {}),
        status: status !== undefined ? status : undefined,
        availability: availability !== undefined ? availability : undefined,
        orderLimit,
      },
      include: { generic: true, brand: true },
    });

    if (stock !== undefined && stock !== "" && !Number.isNaN(parseInt(stock, 10))) {
      // Records the difference in stock history as a manual adjustment
      await setStock(tx, id, parseInt(stock, 10), "Edited in product form");
    }

    if (hasPriceInput(prices)) await setProductPrices(tx, id, prices, session.user.id);

    return product;
  });
  } catch (e) {
    if (e instanceof PriceInputError) return Response.json({ error: e.message }, { status: 400 });
    throw e;
  }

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
