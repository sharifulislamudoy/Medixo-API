import { prisma } from "../../../lib/prisma";
import { moveStock } from "../../../lib/stock";
import { getServerSession } from '../../../lib/context';
import { generateNextSKU } from "../../../lib/sku";
import { slugify, generateUniqueSlug } from "../../../lib/slugify";

export async function GET() {
  const session = await getServerSession();
  if (!session || session.user.role !== "ADMIN") {
    return Response.json({ error: "Unauthorized" }, { status: 401 });
  }

  const products = await prisma.product.findMany({
    include: {
      generic: true,
      brand: true,
      stock: true,
    },
    orderBy: { createdAt: "desc" },
  });

  const mapped = products.map(p => ({
    ...p,
    stock: p.stock?.quantity ?? 0,
    costMargin: p.costMargin,   // 👈 ensure it's exposed
  }));

  return Response.json(mapped);
}

export async function POST(req: Request) {
  const session = await getServerSession();
  if (!session || session.user.role !== "ADMIN") {
    return Response.json({ error: "Unauthorized" }, { status: 401 });
  }

  const {
    name,
    category,
    mrp,
    genericName,
    brandName,
    image,
    costPrice,
    profitMargin,
    costMargin,       // shown as "Purchase Discount (%)" in the admin panel
    stock,
  } = await req.json();

  if (!name || !category || !mrp || !image || !costPrice || profitMargin === undefined) {
    return Response.json({ error: "Missing required fields" }, { status: 400 });
  }
  const stockQuantity = Math.max(0, parseInt(stock ?? "0", 10) || 0); // defaults to 0

  const cost = parseFloat(costPrice);
  const margin = parseFloat(profitMargin);
  const sellPrice = cost * (1 + margin / 100);
  const sku = await generateNextSKU();

  const baseSlug = slugify(name);
  const slug = await generateUniqueSlug(baseSlug, prisma);

  let genericId = null;
  if (genericName) {
    const generic = await prisma.generic.upsert({
      where: { name: genericName },
      update: {},
      create: { name: genericName },
    });
    genericId = generic.id;
  }

  let brandId = null;
  if (brandName) {
    const brand = await prisma.brand.upsert({
      where: { name: brandName },
      update: {},
      create: { name: brandName },
    });
    brandId = brand.id;
  }

  const product = await prisma.$transaction(async (tx) => {
    const newProduct = await tx.product.create({
      data: {
        name,
        slug,
        category,
        sku,
        mrp: parseFloat(mrp),
        genericId,
        brandId,
        image,
        costPrice: cost,
        profitMargin: margin,
        costMargin: costMargin ? parseFloat(costMargin) : null,   // 👈 store
        sellPrice,
      },
      include: { generic: true, brand: true },
    });

    await tx.stock.create({ data: { productId: newProduct.id, quantity: 0 } });
    // Starting stock is booked as the opening entry in stock history
    await moveStock(tx, { productId: newProduct.id, change: stockQuantity, type: "OPENING", note: "Opening stock" });

    return newProduct;
  });

  return Response.json({ ...product, stock: stockQuantity });
}
