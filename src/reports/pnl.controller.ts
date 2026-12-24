// src/reports/pnl.controller.ts — Reports > Profit & loss (admin) and the dashboard summary
//   GET admin/reports/pnl?from=2026-12-01&to=2026-12-20     (or ?days=14, ending today)
// The whole calculation lives in lib/pnl.ts.
import { BadRequestException, Controller, ForbiddenException, Get, Query, Req } from "@nestjs/common";
import type { Request } from "express";
import { authenticate } from "../transport";
import { PnlError, profitAndLoss } from "../lib/pnl";

@Controller("admin/reports/pnl")
export class PnlReportController {
  @Get()
  async report(@Req() req: Request, @Query("from") from?: string, @Query("to") to?: string, @Query("days") days?: string, @Query("route") route?: string) {
    const u = await authenticate(req);
    if (u.role !== "ADMIN") throw new ForbiddenException();
    try {
      return await profitAndLoss(from || undefined, to || undefined, days || undefined, route || undefined);
    } catch (e) {
      if (e instanceof PnlError) throw new BadRequestException(e.message);
      throw e;
    }
  }
}
