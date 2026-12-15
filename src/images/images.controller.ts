// src/images/images.controller.ts
// Admin > Images: products with no photo, a stand-in photo, or a broken link.
import { Body, Controller, ForbiddenException, Get, NotFoundException, Param, Post, Query, Req } from "@nestjs/common";
import type { Request } from "express";
import type { ImageStatus, Prisma } from "@prisma/client";
import { prisma } from "../lib/prisma";
import { authenticate } from "../transport";
import { RECHECK_AFTER_MS, checkProducts } from "../lib/image-health";

async function admin(req: Request) {
  if ((await authenticate(req)).role !== "ADMIN") throw new ForbiddenException();
}

const STATUSES: ImageStatus[] = ["UNCHECKED", "OK", "MISSING", "PLACEHOLDER", "BROKEN"];
const staleWhere = (): Prisma.ProductWhereInput => ({
  OR: [{ imageCheckedAt: null }, { imageCheckedAt: { lt: new Date(Date.now() - RECHECK_AFTER_MS) } }],
});

@Controller()
export class ImagesController {
  /** Counts per status + one page of products. status: MISSING | PLACEHOLDER | BROKEN | UNCHECKED | OK | PROBLEMS */
  @Get("admin/images")
  async summary(@Req() req: Request, @Query("status") status?: string, @Query("page") pageParam?: string, @Query("q") q?: string) {
    await admin(req);
    const grouped = await prisma.product.groupBy({ by: ["imageStatus"], _count: { _all: true } });
    const counts = Object.fromEntries(STATUSES.map((s) => [s, grouped.find((g) => g.imageStatus === s)?._count._all ?? 0]));
    const due = await prisma.product.count({ where: staleWhere() });
    const page = Math.max(1, Number(pageParam) || 1);
    const take = 50;
    const where: Prisma.ProductWhereInput = {
      ...(status === "PROBLEMS" || !status
        ? { imageStatus: { in: ["MISSING", "PLACEHOLDER", "BROKEN"] } }
        : STATUSES.includes(status as ImageStatus)
          ? { imageStatus: status as ImageStatus }
          : {}),
      ...(q ? { OR: [{ name: { contains: q, mode: "insensitive" } }, { sku: { contains: q } }] } : {}),
    };
    const [total, items] = await Promise.all([
      prisma.product.count({ where }),
      prisma.product.findMany({
        where,
        // broken first (they used to work), then stand-ins, then missing
        orderBy: [{ imageStatus: "desc" }, { name: "asc" }],
        skip: (page - 1) * take,
        take,
        select: { id: true, name: true, sku: true, image: true, status: true, imageStatus: true, imageError: true, imageCheckedAt: true, brand: { select: { name: true } } },
      }),
    ]);
    return { counts, problems: counts.MISSING + counts.PLACEHOLDER + counts.BROKEN, due, total, page, pages: Math.max(1, Math.ceil(total / take)), items };
  }

  /**
   * Checks the next batch of products that were never checked or not checked for 24 hours.
   * The admin app calls this again and again until remaining is 0 (works on any hosting, no background job needed).
   */
  @Post("admin/images/check-next")
  async checkNext(@Req() req: Request, @Body() b: { limit?: number }) {
    await admin(req);
    const limit = Math.min(200, Math.max(1, Number(b?.limit) || 100));
    const batch = await prisma.product.findMany({
      where: staleWhere(),
      orderBy: [{ imageCheckedAt: { sort: "asc", nulls: "first" } }],
      take: limit,
      select: { id: true, image: true },
    });
    const counts = await checkProducts(batch);
    const remaining = await prisma.product.count({ where: staleWhere() });
    return { checked: batch.length, counts, remaining };
  }

  /** Check one product now (after fixing its image) */
  @Post("admin/images/:id/check")
  async checkOne(@Req() req: Request, @Param("id") id: string) {
    await admin(req);
    const p = await prisma.product.findUnique({ where: { id }, select: { id: true, image: true } });
    if (!p) throw new NotFoundException();
    await checkProducts([p]);
    return prisma.product.findUnique({ where: { id }, select: { imageStatus: true, imageError: true, imageCheckedAt: true } });
  }

  /**
   * A customer's (or admin's) browser could not load a product photo. We load it ourselves to confirm;
   * a product is re-checked at most once every 10 minutes, so this cannot be abused to hammer anything.
   */
  @Post("public/product-images/:id/broken")
  async reportBroken(@Param("id") id: string) {
    const p = await prisma.product.findUnique({ where: { id }, select: { id: true, image: true, imageCheckedAt: true, imageStatus: true } });
    if (!p) throw new NotFoundException();
    if (p.imageCheckedAt && Date.now() - p.imageCheckedAt.getTime() < 10 * 60 * 1000) return { status: p.imageStatus };
    await checkProducts([p], 1);
    const now = await prisma.product.findUnique({ where: { id }, select: { imageStatus: true } });
    return { status: now?.imageStatus };
  }
}
