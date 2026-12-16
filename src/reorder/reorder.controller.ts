// src/reorder/reorder.controller.ts — Smart reorder
//   Customer: GET me/reorder                 habits (due / soon / later / usual) + last order
//             GET me/reorder/orders/:id      one past order's lines, ready to order again
//   Admin:    POST admin/reorder-reminders/run   send "Time to reorder" now (normally once a day, by itself)
import { Controller, ForbiddenException, Get, NotFoundException, Param, Post, Req } from "@nestjs/common";
import type { Request } from "express";
import { authenticate } from "../transport";
import { orderAgainItems, reorderPlan, sendReorderReminders } from "../lib/reorder";

async function customer(req: Request) {
  const u = await authenticate(req);
  if (u.role !== "SHOP_OWNER") throw new ForbiddenException();
  return u;
}

@Controller()
export class ReorderController {
  @Get("me/reorder")
  async plan(@Req() req: Request) {
    const me = await customer(req);
    const [items, lastOrder] = await Promise.all([reorderPlan(me.id), orderAgainItems(me.id)]);
    const count = (s: string) => items.filter((i) => i.status === s).length;
    return { counts: { due: count("DUE"), soon: count("SOON"), usual: items.filter((i) => i.orders >= 2).length }, items, lastOrder };
  }

  @Get("me/reorder/orders/:id")
  async order(@Req() req: Request, @Param("id") id: string) {
    const me = await customer(req);
    const o = await orderAgainItems(me.id, id);
    if (!o) throw new NotFoundException("Order not found.");
    return o;
  }

  @Post("admin/reorder-reminders/run")
  async run(@Req() req: Request) {
    const u = await authenticate(req);
    if (u.role !== "ADMIN") throw new ForbiddenException();
    return { reminded: await sendReorderReminders(new Date(), { force: true }) };
  }
}
