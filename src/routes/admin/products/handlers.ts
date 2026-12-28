import { prisma } from "../../../lib/prisma";
import { moveStock } from "../../../lib/stock";
import { getServerSession } from '../../../lib/context';
import { generateNextSKU } from "../../../lib/sku";
import { slugify, generateUniqueSlug } from "../../../lib/slugify";
import { imageFieldsFor } from "../../../lib/image-health";
import { hasPriceInput, PriceInputError, readPriceInput, setProductPrices } from "../../../lib/price-set";
import { OrderLimitInputError, readOrderLimit } from "../../../lib/order-limit";
import { autoPrice, getSettings } from "../../../lib/pricing";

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

  // MRP, cost and sell price are optional here. Without a sell price the product
  // is listed as "Needs price" and customers cannot see or order it.
  const body = await req.json();
  const { name, category, genericName, brandName, image, stock } = body;
  let prices: ReturnType<typeof readPriceInput>;
  let orderLimit: number | undefined; // not sent = the default (5)
  try {
    prices = readPriceInput(body);
    orderLimit = readOrderLimit(body.orderLimit);
  } catch (e) {
    if (e instanceof PriceInputError || e instanceof OrderLimitInputError) return Response.json({ error: e.message }, { status: 400 });
    throw e;
  }
  if (prices.mrp && prices.sellPrice && prices.sellPrice > prices.mrp)
    return Response.json({ error: "Sell price cannot be above MRP." }, { status: 400 });

  if (!name || !category || !image) {
    return Response.json({ error: "Missing required fields" }, { status: 400 });
  }
  const stockQuantity = Math.max(0, parseInt(stock ?? "0", 10) || 0); // defaults to 0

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
        mrp: 0,
        genericId,
        brandId,
        image,
        ...imageFieldsFor(image),
        costPrice: 0,
        profitMargin: 0,
        costMargin: null,
        sellPrice: 0,
        orderLimit,
      },
      include: { generic: true, brand: true },
    });

    await tx.stock.create({ data: { productId: newProduct.id, quantity: 0 } });
    // Starting stock is booked as the opening entry in stock history
    await moveStock(tx, { productId: newProduct.id, change: stockQuantity, type: "OPENING", note: "Opening stock" });
    if (hasPriceInput(prices)) await setProductPrices(tx, newProduct.id, prices, session.user.id);
    // no sell price typed: priced automatically from MRP when "New products: MRP − X%" is set
    if (prices.sellPrice === undefined && prices.mrp) {
      const auto = autoPrice(prices.mrp, prices.costPrice ?? 0, await getSettings(tx));
      if (auto != null) {
        await tx.product.update({
          where: { id: newProduct.id },
          data: { sellPrice: auto, profitMargin: prices.costPrice ? Math.round(((auto - prices.costPrice) / prices.costPrice) * 10000) / 100 : 0 },
        });
        await tx.priceChange.create({
          data: { productId: newProduct.id, oldPrice: 0, newPrice: auto, cost: prices.costPrice ?? 0, reason: "AUTO", actorId: session.user.id },
        });
      }
    }

    return newProduct;
  });

  const saved = await prisma.product.findUnique({ where: { id: product.id }, include: { generic: true, brand: true } });
  return Response.json({ ...saved, stock: stockQuantity });
}
