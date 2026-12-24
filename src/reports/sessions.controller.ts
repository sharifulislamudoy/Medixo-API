// src/reports/sessions.controller.ts — Reports > Session analytics (admin)
//   GET admin/reports/sessions?days=30&role=SHOP_OWNER&q=   per-account summary + flags
//   GET admin/reports/sessions/events?userId=&days=&failed=1  sign-in history (latest first)
// Why: one device per account. When an account keeps hopping between devices, or many devices sign in
// to one account, someone may be sharing it (e.g. a competitor watching our rates).
import { BadRequestException, Controller, ForbiddenException, Get, Query, Req } from "@nestjs/common";
import type { Request } from "express";
import type { Prisma } from "@prisma/client";
import { prisma } from "../lib/prisma";
import { authenticate, lifetime } from "../transport";
import { phoneSearch } from "../lib/phone";

const ROLES = ["SHOP_OWNER", "DELIVERY_BOY", "ADMIN"];
const DAY = 86_400_000;

function range(days: unknown) {
  const d = days === undefined || days === "" ? 30 : Number(days);
  if (!Number.isInteger(d) || d < 1 || d > 365) throw new BadRequestException("Days: 1 to 365.");
  return { days: d, from: new Date(Date.now() - d * DAY) };
}

/** Same device = same device id; an old app without one is told apart by browser + system */
const deviceKey = (e: { deviceId: string | null; os: string | null; browser: string | null; deviceType: string | null; userAgent: string | null }) =>
  e.deviceId ?? `ua:${e.userAgent ?? `${e.deviceType}/${e.os}/${e.browser}`}`;

@Controller("admin/reports/sessions")
export class SessionsReportController {
  private async admin(req: Request) {
    const u = await authenticate(req);
    if (u.role !== "ADMIN") throw new ForbiddenException();
  }

  @Get()
  async summary(@Req() req: Request, @Query("days") daysQ?: string, @Query("role") role?: string, @Query("q") q?: string) {
    await this.admin(req);
    const { days, from } = range(daysQ);
    if (role && !ROLES.includes(role)) throw new BadRequestException("Unknown role.");
    const search = q?.trim();
    const userWhere: Prisma.UserWhereInput = {
      ...(role ? { role: role as never } : {}),
      ...(search
        ? { OR: [{ name: { contains: search, mode: "insensitive" } }, { shopName: { contains: search, mode: "insensitive" } }, { phone: { contains: phoneSearch(search) ?? search } }] }
        : {}),
    };
    const events = await prisma.loginEvent.findMany({
      where: { createdAt: { gte: from }, user: userWhere },
      orderBy: { createdAt: "asc" },
      select: { userId: true, success: true, createdAt: true, deviceId: true, os: true, browser: true, deviceType: true, userAgent: true, ip: true, endReason: true },
    });
    const users = await prisma.user.findMany({
      where: { id: { in: [...new Set(events.map((e) => e.userId!).filter(Boolean))] } },
      select: { id: true, name: true, shopName: true, phone: true, role: true, sessions: { where: { createdAt: { gt: new Date(Date.now() - lifetime) } }, select: { createdAt: true }, take: 1 } },
    });
    const byUser = new Map<string, typeof events>();
    for (const e of events) if (e.userId) byUser.set(e.userId, [...(byUser.get(e.userId) ?? []), e]);

    const rows = users.map((u) => {
      const ev = byUser.get(u.id) ?? [];
      const ok = ev.filter((e) => e.success);
      const devices = new Set(ok.map(deviceKey));
      const ips = new Set(ok.map((e) => e.ip).filter(Boolean));
      // a switch = a sign-in on a different device from the one before it
      let switches = 0;
      for (let i = 1; i < ok.length; i++) if (deviceKey(ok[i]) !== deviceKey(ok[i - 1])) switches++;
      const kicked = ok.filter((e) => e.endReason === "OTHER_DEVICE").length;
      const failed = ev.length - ok.length;
      const last = ok.at(-1) ?? null;
      const flags: string[] = [];
      if (u.role !== "ADMIN") {
        if (devices.size >= 3) flags.push("MANY_DEVICES");
        if (switches >= 4) flags.push("DEVICE_HOPPING");
      }
      if (failed >= 5) flags.push("MANY_FAILED");
      return {
        user: { id: u.id, name: u.name, shopName: u.shopName, phone: u.phone, role: u.role },
        logins: ok.length,
        failed,
        devices: devices.size,
        ips: ips.size,
        switches,
        signedOutByOtherDevice: kicked,
        lastLogin: last ? { at: last.createdAt, deviceType: last.deviceType, os: last.os, browser: last.browser, ip: last.ip } : null,
        online: u.sessions.length > 0,
        flags,
      };
    });
    rows.sort((a, b) => b.flags.length - a.flags.length || b.devices - a.devices || +new Date(b.lastLogin?.at ?? 0) - +new Date(a.lastLogin?.at ?? 0));
    // failed tries on phone numbers that are not accounts at all
    const unknown = await prisma.loginEvent.count({ where: { createdAt: { gte: from }, userId: null } });
    return {
      days,
      totals: {
        accounts: rows.length,
        logins: rows.reduce((s, r) => s + r.logins, 0),
        failed: rows.reduce((s, r) => s + r.failed, 0) + unknown,
        unknownPhoneTries: unknown,
        flagged: rows.filter((r) => r.flags.length).length,
        signedOutByOtherDevice: rows.reduce((s, r) => s + r.signedOutByOtherDevice, 0),
      },
      rows,
    };
  }

  @Get("events")
  async events(@Req() req: Request, @Query("days") daysQ?: string, @Query("userId") userId?: string, @Query("failed") failed?: string) {
    await this.admin(req);
    const { from } = range(daysQ);
    const list = await prisma.loginEvent.findMany({
      where: { createdAt: { gte: from }, ...(userId ? { userId } : {}), ...(failed === "1" ? { success: false } : {}) },
      orderBy: { createdAt: "desc" },
      take: 300,
      select: {
        id: true,
        createdAt: true,
        phone: true,
        role: true,
        success: true,
        failReason: true,
        ip: true,
        deviceId: true,
        deviceType: true,
        os: true,
        browser: true,
        endedAt: true,
        endReason: true,
        user: { select: { id: true, name: true, shopName: true } },
      },
    });
    return list.map(({ deviceId, ...e }) => ({ ...e, device: deviceId ? deviceId.slice(0, 8) : null }));
  }
}
