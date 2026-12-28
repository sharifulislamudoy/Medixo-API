import { mineWhere } from "./lib/rider-orders";
import { Prisma } from "@prisma/client";
import { prisma } from "./lib/prisma";
import { readVisibleProducts } from "./lib/product-cards";
import type { Actor } from "./lib/context";
import { startOfToday, endOfToday } from "date-fns";

export async function readNewarrivalsProductFindmany() {
  return prisma.product.findMany({
    where: { status: true, sellPrice: { gt: 0 } },
    orderBy: { createdAt: "desc" },
    take: 10,
    select: {
      id: true,
      name: true,
      slug: true,
      image: true,
      mrp: true,
      sellPrice: true,
      generic: { select: { name: true } },
      brand: { select: { name: true } },
    },
  });
}

export async function readPublicProductsSlugProductFindunique(slug: string) {
  return prisma.product.findUnique({
    where: { slug, status:true, sellPrice: { gt: 0 } },
    select: {
      name: true,
      image: true,
      brand: { select: { name: true } },
      generic: { select: { name: true } },
    },
  });
}

export async function readPublicProductsSlugProductFindunique2(slug: string) {
  return prisma.product.findUnique({
    where: { slug, status:true },
    select: { name: true },
  });
}

export async function readPublicProductsSlugProductFindmany(genericId: string, currentSlug: string) {
  return prisma.product.findMany({
    where: {
      genericId,
      slug: { not: currentSlug },
      status: true, sellPrice: { gt: 0 },
    },
    select: { id:true, name:true, slug:true, category:true, image:true, mrp:true, sellPrice:true,
      availability:true, brandId:true, genericId:true, brand:{select:{name:true}},
      generic:{select:{name:true}}, stock:{select:{quantity:true}} },
    take: 10,
  });
}

export async function readPublicProductsSlugProductFindmany2(genericId: string, brandId: string, currentSlug: string) {
  return prisma.product.findMany({
    where: {
      brandId,
      slug: { not: currentSlug },
      status: true, sellPrice: { gt: 0 },
      genericId: { not: genericId },
    },
    select: { id:true, name:true, slug:true, category:true, image:true, mrp:true, sellPrice:true,
      availability:true, brandId:true, genericId:true, brand:{select:{name:true}},
      generic:{select:{name:true}}, stock:{select:{quantity:true}} },
    take: 10,
  });
}

export async function readPublicProductsSlugProductFindunique3(slug: string) {
  const [product] = await readVisibleProducts(Prisma.sql`p.slug = ${slug}`);
  if (!product) return null;
  const { sku, ...shown } = product;
  return { ...shown, stock: { quantity: product.stock } };
}

/** Product page, below the product: same generic (similar), and same company with another generic (suggested) */
export async function readRelatedProducts(slug: string) {
  // the same company or the same generic as the product with this slug, 10 of each
  const rows = await readVisibleProducts(Prisma.sql`p.id IN (
    (SELECT x.id FROM "Product" x JOIN "Product" me ON me.slug = ${slug} AND x."genericId" = me."genericId"
      WHERE x.id <> me.id AND x.status AND x."sellPrice" > 0 LIMIT 10)
    UNION ALL
    (SELECT x.id FROM "Product" x JOIN "Product" me ON me.slug = ${slug} AND x."brandId" = me."brandId" AND x."genericId" <> me."genericId"
      WHERE x.status AND x."sellPrice" > 0 LIMIT 10)
    UNION ALL
    SELECT me.id FROM "Product" me WHERE me.slug = ${slug})`);
  const me = rows.find((p) => p.slug === slug);
  if (!me?.genericId) return { similar: [], suggested: [] };
  const others = rows.filter((p) => p.id !== me.id);
  return { similar: others.filter((p) => p.genericId === me.genericId), suggested: others.filter((p) => p.genericId !== me.genericId) };
}

export async function readPublicAdvertisementSlugAdvertisementFindunique(slug: string) {
  return prisma.advertisement.findUnique({
    where: { slug, isVisible: true },
  });
}

export async function readDashboardAdminUserCount() {
  return prisma.user.count();
}

export async function readDashboardAdminUserCount2() {
  return prisma.user.count({ where: { status: "PENDING" } });
}

export async function readDashboardAdminOrderCount() {
  return prisma.order.count({ where: { status: "PROCESSING" } });
}

export async function readDashboardAdminUsersUserFindmany() {
  return prisma.user.findMany({
    select: {
      id: true,
      name: true,
      email: true,
      phone: true,
      address: true,
      shopName: true,
      role: true,
      status: true,
      vehicle: true,
      createdAt: true,
      deliveryCode: {
        select: {
          id: true,
          code: true,
        },
      },
      // New bank fields
      bankAccountNumber: true,
      bankBranch: true,
      accountHolderName: true,
    },
    orderBy: { createdAt: "desc" },
  });
}

export async function readDashboardAdminReviewsOrderFindmany() {
  return prisma.order.findMany({
    where: {
      reviewRating: { not: null },
    },
    orderBy: { reviewedAt: { sort: "desc", nulls: "last" } },
    select: {
      id: true,
      invoiceNo: true,
      reviewRating: true,
      reviewComment: true,
      customerName: true,
      deliveryDate: true,
      user: {
        select: {
          id: true,
          name: true,
          email: true,
          phone: true,
          shopName: true,
        },
      },
    },
  });
}

export async function readDashboardAdminUserActivitiesUserFindmany() {
  return prisma.user.findMany({
    where: {
      role: "SHOP_OWNER",
      OR: [
        { orders: { some: {} } },
        { pageViews: { some: {} } },
      ],
    },
    select: {
      id: true,
      name: true,
      email: true,
      phone: true,
      role: true,
      orders: {
        select: {
          status: true,
          totalAmount: true,
        },
      },
      pageViews: {
        select: {
          page: true,
          timestamp: true,
        },
        orderBy: { timestamp: "asc" },
      },
    },
  });
}

export async function readPublicDeliveryBoyLeaderboardUserFindmany(actor: Actor) {
  return prisma.user.findMany({
    where: { role: "DELIVERY_BOY" },
    select: {
      id: true,
      name: true,
      deliveryCode: {
        select: {
          id: true,
          code: true,
        },
      },
    },
  });
}

/** Delivered orders per delivery man (deliveryCodeId = his own code; an order given to him counts for him) */
export async function readPublicDeliveryBoyLeaderboardOrderGroupby(actor: Actor) {
  const rows = await prisma.$queryRaw<{ deliveryCodeId: string; count: number; total: number }[]>`
    SELECT u."deliveryCodeId", COUNT(*)::int AS count, SUM(o."totalAmount")::float8 AS total
    FROM "Order" o
    LEFT JOIN "OrderRider" r ON r."orderId" = o.id
    JOIN "User" u ON u.role = 'DELIVERY_BOY'
      AND (u.id = r."riderId" OR (r."riderId" IS NULL AND u."deliveryCodeId" = o."deliveryCodeId"))
    WHERE o.status = 'DELIVERED' AND u."deliveryCodeId" IS NOT NULL
    GROUP BY u."deliveryCodeId"`;
  return rows.map((r) => ({ deliveryCodeId: r.deliveryCodeId, _count: { id: r.count }, _sum: { totalAmount: r.total } }));
}

export async function readPublicOrdersUserFindunique(actor: Actor) {
  return prisma.user.findUnique({
    where: { id: actor.id },
    select: {
      deliveryCode: {
        select: { id: true, code: true },
      },
    },
  });
}

export async function readPublicOrdersOrderFindmany(actor: Actor) {
  return prisma.order.findMany({
    where: {
      AND: [mineWhere(actor)],
      status: "SHIPPED",
    },
    orderBy: { orderDate: "desc" },
    select: {
      id: true,
      invoiceNo: true,
      orderDate: true,
      customerName: true,
      customerShopName: true,
      customerPhone: true,
      totalAmount: true,
      status: true,
    },
  });
}

export async function readPublicCashUserFindunique(actor: Actor) {
  return prisma.user.findUnique({
    where: { id: actor.id },
    select: { deliveryCodeId: true },
  });
}

export async function readPublicCashOrderFindmany(actor: Actor) {
  return prisma.order.findMany({
    where: {
      AND: [mineWhere(actor)],
      updatedAt: {
        gte: startOfToday(),
        lte: endOfToday(),
      },
    },
    include: {
      items: {
        include: {
          product: {
            select: {
              name: true,
              image: true,
            },
          },
        },
      },
    },
    orderBy: { updatedAt: "desc" },
  });
}

export async function readPublicDeliveryBoyHistoryUserFindunique(actor: Actor) {
  return prisma.user.findUnique({
    where: { id: actor.id },
    select: { deliveryCodeId: true },
  });
}

export async function readPublicDeliveryBoyHistoryOrderFindmany(actor: Actor) {
  return prisma.order.findMany({
    where: {
      AND: [mineWhere(actor)],
      status: { in: ["DELIVERED", "RETURNED"] },
    },
    include: {
      items: {
        include: {
          product: { select: { name: true, image: true } },
        },
      },
    },
    orderBy: { updatedAt: "desc" },
  });
}

export async function readPublicOrdersIdUserFindunique(actor: Actor) {
  return prisma.user.findUnique({
    where: { id: actor.id },
    select: { deliveryCodeId: true },
  });
}

export async function readPublicOrdersIdOrderFindunique(id: string, actor: Actor) {
  return prisma.order.findUnique({
    where: { id, AND: [mineWhere(actor)] },
    include: {
      items: {
        include: {
          product: { select: { name: true, image: true } },
        },
      },
    },
  });
}

export async function readPublicOrdersIdReturnUserFindunique(actor: Actor) {
  return prisma.user.findUnique({
    where: { id: actor.id },
    select: { deliveryCodeId: true },
  });
}

export async function readPublicOrdersIdReturnOrderFindunique(id: string, actor: Actor) {
  return prisma.order.findUnique({
    where: { id, AND: [mineWhere(actor)] },
    include: {
      items: {
        include: {
          product: { select: { id: true, name: true, image: true, sellPrice: true } },
        },
      },
    },
  });
}

export async function readPublicOrdersIdMissingOrderFindunique(id: string, actor: Actor) {
  return prisma.order.findUnique({
    where: { id, AND: [mineWhere(actor)] },
    include: {
      items: {
        include: {
          product: {
            select: { id: true, name: true, image: true, sellPrice: true },
          },
        },
      },
    },
  });
}

export async function readPublicOrdersIdMissingUserFindunique(actor: Actor) {
  return prisma.user.findUnique({
    where: { id: actor.id },
    select: { deliveryCodeId: true },
  });
}
