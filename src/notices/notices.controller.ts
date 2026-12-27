// src/notices/notices.controller.ts
//   Special notices   Admin:    GET/POST admin/notices   PUT/DELETE admin/notices/:id
//                     Customer: GET notices              the ones showing now
import { BadRequestException, Body, Controller, Delete, ForbiddenException, Get, NotFoundException, Param, Post, Put, Req } from "@nestjs/common";
import type { Request } from "express";
import type { Notice } from "@prisma/client";
import { prisma } from "../lib/prisma";
import { authenticate } from "../transport";
import { notifyCustomers, withdrawMessage } from "../lib/customer-messages";

async function admin(req: Request) {
  const u = await authenticate(req);
  if (u.role !== "ADMIN") throw new ForbiddenException();
}

type NoticeBody = { title?: unknown; message?: unknown; isVisible?: unknown; lastDay?: unknown };

/** lastDay "YYYY-MM-DD" (Dhaka) → hidden from the start of the next day; empty = no end */
function readNotice(b: NoticeBody) {
  const title = typeof b?.title === "string" ? b.title.trim() : "";
  const message = typeof b?.message === "string" ? b.message.trim() : "";
  if (!title || title.length > 100) throw new BadRequestException("Title: 1 to 100 letters.");
  if (!message || message.length > 2000) throw new BadRequestException("Notice: 1 to 2000 letters.");
  let endsAt: Date | null = null;
  if (b.lastDay) {
    const start = typeof b.lastDay === "string" && /^\d{4}-\d{2}-\d{2}$/.test(b.lastDay) ? new Date(b.lastDay + "T00:00:00+06:00") : new Date(NaN);
    if (Number.isNaN(start.getTime())) throw new BadRequestException("Last day: choose a date.");
    endsAt = new Date(start.getTime() + 864e5);
  }
  return { title, message, isVisible: b.isVisible !== false, endsAt };
}

const showing = (n: Notice) => n.isVisible && (!n.endsAt || n.endsAt > new Date());

/** Send it the first time it shows; keep the bell in step with later edits. Returns phones reached (null = not sent now). */
async function announce(n: Notice) {
  if (showing(n)) return notifyCustomers({ kind: "NOTICE", sourceId: n.id, title: n.title, body: n.message, link: "/notices" });
  if (!n.isVisible) await withdrawMessage("NOTICE", n.id);
  return null;
}

@Controller()
export class NoticesController {
  @Get("notices")
  async current(@Req() req: Request) {
    await authenticate(req);
    return prisma.notice.findMany({
      where: { isVisible: true, OR: [{ endsAt: null }, { endsAt: { gt: new Date() } }] },
      orderBy: { createdAt: "desc" },
      take: 20,
      select: { id: true, title: true, message: true, createdAt: true, updatedAt: true },
    });
  }

  @Get("admin/notices")
  async list(@Req() req: Request) {
    await admin(req);
    return prisma.notice.findMany({ orderBy: { createdAt: "desc" }, take: 200 });
  }

  @Post("admin/notices")
  async create(@Req() req: Request, @Body() b: NoticeBody) {
    await admin(req);
    const data = readNotice(b);
    if (data.endsAt && data.endsAt <= new Date()) throw new BadRequestException("The last day is already over.");
    const notice = await prisma.notice.create({ data });
    return { ...notice, phones: await announce(notice) };
  }

  @Put("admin/notices/:id")
  async update(@Req() req: Request, @Param("id") id: string, @Body() b: NoticeBody) {
    await admin(req);
    const data = readNotice(b);
    if (!(await prisma.notice.findUnique({ where: { id }, select: { id: true } }))) throw new NotFoundException("Notice not found.");
    const notice = await prisma.notice.update({ where: { id }, data });
    return { ...notice, phones: await announce(notice) };
  }

  @Delete("admin/notices/:id")
  async remove(@Req() req: Request, @Param("id") id: string) {
    await admin(req);
    await prisma.notice.deleteMany({ where: { id } });
    await withdrawMessage("NOTICE", id);
    return { ok: true };
  }
}
