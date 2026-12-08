import { prisma } from "./lib/prisma";
import type { Actor } from "./lib/context";
import { startOfToday, endOfToday } from "date-fns";

export async function readNewarrivalsProductFindmany() {
  return prisma.product.findMany({
    where: { status: true },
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
    where: { slug, status:true },
    select: {
      name: true,
      description: true,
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
      status: true,
    },
    select: { id:true, name:true, slug:true, category:true, image:true, mrp:true, sellPrice:true,
      description:true, availability:true, brandId:true, genericId:true, brand:{select:{name:true}},
      generic:{select:{name:true}}, stock:{select:{quantity:true}} },
    take: 10,
  });
}

export async function readPublicProductsSlugProductFindmany2(genericId: string, brandId: string, currentSlug: string) {
  return prisma.product.findMany({
    where: {
      brandId,
      slug: { not: currentSlug },
      status: true,
      genericId: { not: genericId },
    },
    select: { id:true, name:true, slug:true, category:true, image:true, mrp:true, sellPrice:true,
      description:true, availability:true, brandId:true, genericId:true, brand:{select:{name:true}},
      generic:{select:{name:true}}, stock:{select:{quantity:true}} },
    take: 10,
  });
}

export async function readPublicProductsSlugProductFindunique3(slug: string) {
  return prisma.product.findUnique({
    where: { slug, status:true },
    select: { id:true, name:true, slug:true, category:true, image:true, mrp:true, sellPrice:true,
      description:true, availability:true, brandId:true, genericId:true, brand:{select:{name:true}},
      generic:{select:{name:true}}, stock:{select:{quantity:true}} },
  });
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
      area: {
        select: {
          name: true,
          trCode: true,
        },
      },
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
    orderBy: { updatedAt: "desc" },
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

export async function readPublicDeliveryBoyLeaderboardOrderGroupby(actor: Actor) {
  return prisma.order.groupBy({
    by: ["deliveryCodeId"],
    where: {
      status: "DELIVERED",
      deliveryCodeId: { not: null },
    },
    _count: { id: true },
    _sum: { totalAmount: true },
  });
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
      deliveryCodeId: actor.deliveryCodeId!,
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
      deliveryCodeId: actor.deliveryCodeId!,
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
      deliveryCodeId: actor.deliveryCodeId!,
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
    where: { id, deliveryCodeId: actor.deliveryCodeId! },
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
    where: { id, deliveryCodeId: actor.deliveryCodeId! },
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
    where: { id, deliveryCodeId: actor.deliveryCodeId! },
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
