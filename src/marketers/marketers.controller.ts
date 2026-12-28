// src/marketers/marketers.controller.ts — marketing people (no login of their own)
//   Anyone: GET    public/marketers               active ones, for the sign-up form
//   Admin:  GET    admin/marketers                everyone, with how many shops each brought
//           POST   admin/marketers                {name, phone}
//           PATCH  admin/marketers/:id            {name?, phone?, active?}
//           DELETE admin/marketers/:id            only when no shop is under them (otherwise turn them off)
//           GET    admin/marketers/:id/shops      the shops under them, with how much each has ordered
//           GET    admin/customers/:id/marketer   PUT {marketerId | null}
import { BadRequestException, Body, ConflictException, Controller, Delete, ForbiddenException, Get, NotFoundException, Param, Patch, Post, Put, Req } from "@nestjs/common";
import type { Request } from "express";
import { orIfMissing } from "../lib/marketers";
import { PHONE_ERROR, normalizeBdPhone, phoneForms } from "../lib/phone";
import { toPaisa, toTaka } from "../lib/invoice";
import { dueByCustomer } from "../lib/payments";
import { prisma } from "../lib/prisma";
import { authenticate } from "../transport";

type Input = { name?: unknown; phone?: unknown; active?: unknown };

async function admin(req: Request) {
  const u = await authenticate(req);
  if (u.role !== "ADMIN") throw new ForbiddenException();
}
function cleanName(v: unknown) {
  const name = typeof v === "string" ? v.trim() : "";
  if (!name || name.length > 80) throw new BadRequestException("Enter a name (up to 80 characters).");
  return name;
}
function cleanPhone(v: unknown) {
  const phone = normalizeBdPhone(v);
  if (!phone) throw new BadRequestException(PHONE_ERROR);
  return phone;
}
/** The same number may still be saved in its older 01… form, which the unique index cannot see */
async function checkFree(phone: string, exceptId?: string) {
  const taken = await prisma.marketer.findFirst({ where: { phone: { in: phoneForms(phone) }, id: exceptId ? { not: exceptId } : undefined }, select: { id: true } });
  if (taken) throw new ConflictException("Another marketing person has this phone number.");
  return phone;
}
/** database errors the admin can do something about */
async function save<T>(query: Promise<T>): Promise<T> {
  try {
    return await query;
  } catch (e) {
    const code = (e as { code?: string }).code;
    if (code === "P2002") throw new ConflictException("Another marketing person has this phone number.");
    if (code === "P2003") throw new ConflictException("Shops are under this person. Turn them off instead of deleting.");
    if (code === "P2025") throw new NotFoundException("Marketing person not found.");
    if (code === "P2021") throw new ConflictException("The database is not updated yet. Run: npx prisma migrate deploy");
    throw e;
  }
}

@Controller()
export class MarketersController {
  @Get("public/marketers")
  async forSignup() {
    return orIfMissing(prisma.marketer.findMany({ where: { active: true }, select: { id: true, name: true, phone: true }, orderBy: { name: "asc" } }), []);
  }

  @Get("admin/marketers")
  async list(@Req() req: Request) {
    await admin(req);
    const rows = await save(prisma.marketer.findMany({ include: { _count: { select: { customers: true } } }, orderBy: [{ active: "desc" }, { name: "asc" }] }));
    return rows.map(({ _count, ...m }) => ({ ...m, customers: _count.customers }));
  }

  @Post("admin/marketers")
  async create(@Req() req: Request, @Body() b: Input) {
    await admin(req);
    return save(prisma.marketer.create({ data: { name: cleanName(b?.name), phone: await save(checkFree(cleanPhone(b?.phone))) } }));
  }

  @Patch("admin/marketers/:id")
  async update(@Req() req: Request, @Param("id") id: string, @Body() b: Input) {
    await admin(req);
    if (b?.active !== undefined && typeof b.active !== "boolean") throw new BadRequestException("active must be true or false.");
    return save(
      prisma.marketer.update({
        where: { id },
        data: {
          name: b?.name === undefined ? undefined : cleanName(b.name),
          phone: b?.phone === undefined ? undefined : await save(checkFree(cleanPhone(b.phone), id)),
          active: b?.active as boolean | undefined,
        },
      }),
    );
  }

  @Delete("admin/marketers/:id")
  async remove(@Req() req: Request, @Param("id") id: string) {
    await admin(req);
    await save(prisma.marketer.delete({ where: { id } }));
    return { ok: true };
  }

  /** Orders and amounts are everything ordered so far except cancelled orders; amounts are after returns and discounts. */
  @Get("admin/marketers/:id/shops")
  async shops(@Req() req: Request, @Param("id") id: string) {
    await admin(req);
    const marketer = await save(
      prisma.marketer.findUnique({
        where: { id },
        select: {
          id: true,
          name: true,
          phone: true,
          customers: { select: { user: { select: { id: true, name: true, shopName: true, phone: true, address: true, status: true, createdAt: true } } } },
        },
      }),
    );
    if (!marketer) throw new NotFoundException("Marketing person not found.");
    const users = marketer.customers.map((c) => c.user);
    const ids = users.map((u) => u.id);
    const [orders, dues] = await Promise.all([
      prisma.order.groupBy({ by: ["userId"], where: { userId: { in: ids }, status: { not: "CANCELLED" } }, _count: { _all: true }, _sum: { totalAmount: true }, _max: { orderDate: true } }),
      dueByCustomer(prisma, ids),
    ]);
    const byUser = new Map(orders.map((o) => [o.userId, o]));
    const shops = users
      .map(({ createdAt, ...u }) => {
        const o = byUser.get(u.id);
        return { ...u, joinedAt: createdAt, orders: o?._count._all ?? 0, amount: toTaka(toPaisa(o?._sum.totalAmount ?? 0)), lastOrderAt: o?._max.orderDate ?? null, due: Math.max(0, dues.get(u.id) ?? 0) };
      })
      .sort((a, b) => b.amount - a.amount || a.name.localeCompare(b.name));
    const sum = (k: "amount" | "due") => toTaka(shops.reduce((s, x) => s + toPaisa(x[k]), 0));
    return {
      marketer: { id: marketer.id, name: marketer.name, phone: marketer.phone },
      shops,
      totals: { shops: shops.length, orders: shops.reduce((s, x) => s + x.orders, 0), amount: sum("amount"), due: sum("due") },
    };
  }

  @Get("admin/customers/:id/marketer")
  async ofCustomer(@Req() req: Request, @Param("id") userId: string) {
    await admin(req);
    const row = await orIfMissing(prisma.customerMarketer.findUnique({ where: { userId }, select: { marketer: { select: { id: true, name: true, phone: true } } } }), null);
    return { marketer: row?.marketer ?? null };
  }

  @Put("admin/customers/:id/marketer")
  async setForCustomer(@Req() req: Request, @Param("id") userId: string, @Body() b: { marketerId?: unknown }) {
    await admin(req);
    const shop = await prisma.user.findUnique({ where: { id: userId }, select: { role: true } });
    if (shop?.role !== "SHOP_OWNER") throw new NotFoundException("Shop not found.");
    const marketerId = b?.marketerId;
    if (marketerId === null) {
      await save(prisma.customerMarketer.deleteMany({ where: { userId } }));
      return { ok: true };
    }
    if (typeof marketerId !== "string" || !(await save(prisma.marketer.findUnique({ where: { id: marketerId }, select: { id: true } }))))
      throw new BadRequestException("Choose a marketing person.");
    await save(prisma.customerMarketer.upsert({ where: { userId }, update: { marketerId }, create: { userId, marketerId } }));
    return { ok: true };
  }
}
