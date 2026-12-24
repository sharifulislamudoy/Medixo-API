// Live-update tickets (admin pages, supplier page) and the daily job the Cloudflare worker calls.
import { Controller, ForbiddenException, Get, HttpCode, Post, Req, ServiceUnavailableException, UnauthorizedException } from "@nestjs/common";
import type { Request } from "express";
import { timingSafeEqual } from "node:crypto";
import { authenticate } from "./transport";
import { issueTicket } from "./lib/realtime";
import { vendorSession } from "./procurement/vendor-auth";
import { sendReorderReminders } from "./lib/reorder";
import { resyncAllPaymentStatus } from "./lib/payments";
import { closeExpired } from "./lib/buying";
import { prisma } from "./lib/prisma";

function ticketOr503(channel: string) {
  const t = issueTicket(channel);
  if (!t) throw new ServiceUnavailableException("Live updates are not configured.");
  return t;
}

@Controller()
export class RealtimeController {
  /** Admin pages (live map, Buying) listen on the "admin" channel. */
  @Post("admin/realtime-ticket")
  async admin(@Req() req: Request) {
    if ((await authenticate(req)).role !== "ADMIN") throw new ForbiddenException();
    return ticketOr503("admin");
  }

  /** The /supplier page listens on the "suppliers" channel (a signed-in supplier only). */
  @Post("supplier/live/realtime-ticket")
  async supplier(@Req() req: Request) {
    await vendorSession(req);
    return ticketOr503("suppliers");
  }

  /**
   * Once a day (Cloudflare cron, 10:30 am Dhaka): "time to reorder" bell messages, paid/due labels
   * re-checked, buying lists whose time passed are closed. Safe to run more than once.
   * Header: Authorization: Bearer <CRON_SECRET>
   */
  @Get("cron/daily")
  @HttpCode(200)
  async daily(@Req() req: Request) {
    const key = process.env.CRON_SECRET || "";
    const got = (req.headers.authorization || "").replace(/^Bearer /, "");
    if (key.length < 16 || got.length !== key.length || !timingSafeEqual(Buffer.from(got), Buffer.from(key)))
      throw new UnauthorizedException();
    const started = Date.now();
    await closeExpired(prisma);
    const reminded = process.env.REORDER_REMINDERS === "off" ? 0 : await sendReorderReminders(new Date());
    const shops = await resyncAllPaymentStatus(prisma);
    return { ok: true, reminded, paymentLabelsChecked: shops, ms: Date.now() - started };
  }
}
