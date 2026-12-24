// Forecasts and supplier invoices.
//
// FORECAST: "I can give N more boxes at ৳R" on top of what we need. The admin accepts (all or part)
// or rejects. Accepting adds an extra line to that supplier's invoice (never re-split to others),
// and the supplier sees it on /supplier (plus an e-mail).
//
// INVOICE: after a buying list closes, each supplier gets one invoice: SL, product, qty,
// % below MRP, cost, subtotal. It stays PENDING (nothing in stock yet). When the goods are
// checked at the office the admin confirms it: stock goes up at that rate (moving average),
// the supplier ledger gets the amount, and anything that did not come is recorded as short.
import {
  BadRequestException,
  Body,
  ConflictException,
  Controller,
  ForbiddenException,
  Get,
  GoneException,
  NotFoundException,
  Param,
  Post,
  Query,
  Req,
} from "@nestjs/common";
import type { Request } from "express";
import { Prisma } from "@prisma/client";
import { prisma } from "../lib/prisma";
import { authenticate } from "../transport";
import { toPaisa } from "../lib/invoice";
import { closeExpired, currentList } from "../lib/buying";
import { buyingChanged, publish } from "../lib/realtime";
import { mailVendor, vendorSession } from "./vendor-auth";
import { receiveOffer } from "./supplier-accounts";

type Tx = Prisma.TransactionClient;
const UUID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

async function admin(req: Request) {
  const user = await authenticate(req);
  if (user.role !== "ADMIN") throw new ForbiddenException();
  return user.id as string;
}
function rateOf(input: unknown) {
  const value = String(input ?? "");
  if (!/^\d{1,10}(\.\d{1,2})?$/.test(value)) throw new BadRequestException("Rate: a positive amount with up to two decimals.");
  const d = new Prisma.Decimal(value);
  if (d.lte(0)) throw new BadRequestException("Rate must be more than 0.");
  return d;
}
/** % below MRP the supplier gives: (MRP − rate) ÷ MRP × 100, two decimals. null without MRP. */
export function percentOffMrp(mrp: number | null | undefined, rate: number) {
  if (!mrp || mrp <= 0) return null;
  return Math.round(((toPaisa(mrp) - toPaisa(rate)) / toPaisa(mrp)) * 10000) / 100;
}

// ---------- invoices ----------

const invoiceOfferSelect = {
  id: true,
  vendorId: true,
  vendorName: true,
  vendor: { select: { name: true, shopName: true, phone: true, address: true } },
  allocated: true,
  shortQuantity: true,
  extra: true,
  rate: true,
  entries: { where: { exchangeId: null }, select: { quantity: true } },
  item: {
    select: {
      procurementId: true,
      snapshotName: true,
      snapshotSku: true,
      unit: true,
      mrp: true,
      product: { select: { mrp: true, brand: { select: { name: true } } } },
      procurement: { select: { id: true, prNumber: true, state: true, opensAt: true, closedAt: true, expiresAt: true, createdAt: true } },
    },
  },
} satisfies Prisma.SupplierOfferSelect;
type InvoiceOffer = Prisma.SupplierOfferGetPayload<{ select: typeof invoiceOfferSelect }>;

/** Offers (allocated > 0) grouped into one invoice per list per supplier. Money in paisa, exact. */
function toInvoices(offers: InvoiceOffer[]) {
  const groups = new Map<string, InvoiceOffer[]>();
  for (const o of offers) {
    const k = o.item.procurementId + "|" + o.vendorId;
    groups.set(k, [...(groups.get(k) ?? []), o]);
  }
  return [...groups.values()].map((list) => {
    const p = list[0].item.procurement;
    list.sort((a, b) => (a.item.snapshotName ?? "").localeCompare(b.item.snapshotName ?? "") || Number(a.extra) - Number(b.extra));
    let subtotal = 0, receivedValue = 0, outstandingBoxes = 0, shortBoxes = 0;
    const lines = list.map((o, i) => {
      const rate = Number(o.rate);
      const received = o.entries.reduce((s, e) => s + (e.quantity ?? 0), 0);
      const quantity = o.allocated - o.shortQuantity; // what the supplier delivers (and is paid for)
      const outstanding = Math.max(0, quantity - received);
      const mrp = o.item.mrp ?? o.item.product?.mrp ?? null;
      subtotal += toPaisa(rate) * quantity;
      receivedValue += toPaisa(rate) * received;
      outstandingBoxes += outstanding;
      shortBoxes += o.shortQuantity;
      return {
        sl: i + 1,
        offerId: o.id,
        product: o.item.snapshotName,
        sku: o.item.snapshotSku,
        company: o.item.product?.brand?.name ?? null,
        unit: o.item.unit,
        extra: o.extra,
        quantity,
        ordered: o.allocated,
        received,
        short: o.shortQuantity,
        outstanding,
        mrp,
        percentOffMrp: percentOffMrp(mrp, rate),
        rate,
        amount: (toPaisa(rate) * quantity) / 100,
      };
    });
    return {
      id: `${p.id}:${list[0].vendorId}`,
      listId: p.id,
      listNo: p.prNumber,
      listState: p.state,
      date: p.closedAt ?? p.expiresAt ?? p.opensAt ?? p.createdAt,
      vendorId: list[0].vendorId,
      vendorName: list[0].vendorName,
      vendor: {
        name: list[0].vendor?.name ?? list[0].vendorName,
        shopName: list[0].vendor?.shopName ?? null,
        phone: list[0].vendor?.phone ?? null,
        address: list[0].vendor?.address ?? null,
      },
      status: outstandingBoxes > 0 ? ("PENDING" as const) : ("CONFIRMED" as const),
      lines,
      subtotal: subtotal / 100,
      receivedValue: receivedValue / 100,
      outstandingBoxes,
      shortBoxes,
    };
  });
}

async function invoices(where: Prisma.SupplierOfferWhereInput) {
  const offers = await prisma.supplierOffer.findMany({
    where: { allocated: { gt: 0 }, item: { procurement: { state: "CLOSED" } }, ...where },
    select: invoiceOfferSelect,
  });
  return toInvoices(offers).sort((a, b) => +new Date(b.date) - +new Date(a.date) || a.vendorName.localeCompare(b.vendorName));
}

// ---------- forecasts ----------

const forecastView = (f: { id: string; vendorName: string; quantity: number; rate: Prisma.Decimal; status: string; acceptedQuantity: number; createdAt: Date; decidedAt: Date | null }, mrp: number | null) => ({
  id: f.id,
  vendorName: f.vendorName,
  quantity: f.quantity,
  rate: Number(f.rate),
  percentOffMrp: percentOffMrp(mrp, Number(f.rate)),
  status: f.status,
  acceptedQuantity: f.acceptedQuantity,
  createdAt: f.createdAt,
  decidedAt: f.decidedAt,
});

@Controller()
export class SupplierInvoicesController {
  // ===== supplier side (/supplier) =====

  /** Forecast on the open list: quantity 0 takes it back (only while not decided). */
  @Post("supplier/live/forecast")
  async forecast(@Req() req: Request, @Body() b: { itemId: string; quantity: number; rate?: string }) {
    const s = await vendorSession(req);
    if (typeof b.itemId !== "string" || !Number.isSafeInteger(b.quantity) || b.quantity < 0 || b.quantity > 100000)
      throw new BadRequestException("Enter a whole quantity.");
    const rate = b.quantity === 0 ? null : rateOf(b.rate);
    const result = await prisma.$transaction(async (tx) => {
      const item = await tx.procurementItem.findUnique({ where: { id: b.itemId }, select: { id: true, procurementId: true, requiredQuantity: true } });
      if (!item) throw new NotFoundException();
      await tx.$queryRaw`SELECT id FROM "Procurement" WHERE id=${item.procurementId} FOR UPDATE`;
      await closeExpired(tx);
      const list = await tx.procurement.findUniqueOrThrow({ where: { id: item.procurementId }, select: { state: true } });
      if (list.state !== "OPEN" || item.requiredQuantity <= 0) throw new GoneException("Buying is closed now.");
      const mine = await tx.supplierForecast.findUnique({ where: { itemId_vendorId: { itemId: item.id, vendorId: s.vendorId } } });
      if (mine && mine.status !== "PENDING") throw new ConflictException("Medixo already answered this forecast.");
      if (b.quantity === 0) {
        if (mine) await tx.supplierForecast.delete({ where: { id: mine.id } });
        return { ok: true, forecast: null };
      }
      const f = await tx.supplierForecast.upsert({
        where: { itemId_vendorId: { itemId: item.id, vendorId: s.vendorId } },
        update: { quantity: b.quantity, rate: rate! },
        create: { itemId: item.id, vendorId: s.vendorId, vendorName: s.vendor.name, quantity: b.quantity, rate: rate! },
      });
      return { ok: true, forecast: { quantity: f.quantity, rate: Number(f.rate), status: f.status } };
    });
    await publish("admin", "buying", { reason: "forecast" });
    return result;
  }

  /** This supplier's invoices (latest 30). */
  @Get("supplier/live/invoices")
  async myInvoices(@Req() req: Request) {
    const s = await vendorSession(req);
    // an invoice where nothing came at all (every box short) has nothing to show the supplier
    return (await invoices({ vendorId: s.vendorId })).filter((i) => i.lines.some((l) => l.quantity > 0)).slice(0, 30);
  }

  // ===== admin side =====

  /** Accept a forecast (all or part): an extra line on this supplier's invoice. */
  @Post("admin/buying/forecasts/:id/accept")
  async accept(@Req() req: Request, @Param("id") id: string, @Body() b: { quantity?: number }) {
    await admin(req);
    const done = await prisma.$transaction(async (tx) => {
      const f = await tx.supplierForecast.findUnique({ where: { id }, include: { item: { select: { procurementId: true, snapshotName: true, unit: true } } } });
      if (!f) throw new NotFoundException();
      await tx.$queryRaw`SELECT id FROM "Procurement" WHERE id=${f.item.procurementId} FOR UPDATE`;
      if (f.status !== "PENDING") throw new ConflictException("Already answered.");
      const qty = b.quantity ?? f.quantity;
      if (!Number.isSafeInteger(qty) || qty < 1 || qty > f.quantity) throw new BadRequestException(`Accept 1 to ${f.quantity}.`);
      const offer = await tx.supplierOffer.create({
        data: {
          itemId: f.itemId,
          vendorId: f.vendorId,
          vendorName: f.vendorName,
          requestId: "forecast:" + f.id,
          quantity: qty,
          allocated: qty,
          rate: f.rate,
          extra: true,
        },
      });
      await tx.supplierForecast.update({ where: { id }, data: { status: "ACCEPTED", acceptedQuantity: qty, offerId: offer.id, decidedAt: new Date() } });
      return { vendorId: f.vendorId, name: f.item.snapshotName, unit: f.item.unit, qty, rate: Number(f.rate) };
    });
    const v = await prisma.vendor.findUnique({ where: { id: done.vendorId }, select: { bidEmail: true, email: true, name: true } });
    await mailVendor(
      v?.bidEmail || v?.email,
      `Medixo accepted your extra offer: ${done.name}`,
      `Hello ${v?.name ?? ""},\n\nMedixo accepted ${done.qty} ${done.unit} of ${done.name} at ৳${done.rate.toFixed(2)} (your forecast). It is added to your invoice for this buying list.\n\nMedixo`,
    );
    await buyingChanged("forecast-accepted");
    return { ok: true, accepted: done.qty };
  }

  @Post("admin/buying/forecasts/:id/reject")
  async reject(@Req() req: Request, @Param("id") id: string) {
    await admin(req);
    const r = await prisma.supplierForecast.updateMany({ where: { id, status: "PENDING" }, data: { status: "REJECTED", decidedAt: new Date() } });
    if (!r.count) throw new ConflictException("Already answered or not found.");
    await buyingChanged("forecast-rejected");
    return { ok: true };
  }

  /** Forecasts of one list (the open one by default), with the line they belong to. */
  @Get("admin/buying/forecasts")
  async forecasts(@Req() req: Request, @Query("listId") listId?: string) {
    await admin(req);
    const id = listId || (await currentList(prisma))?.id;
    if (!id) return [];
    const rows = await prisma.supplierForecast.findMany({
      where: { item: { procurementId: id } },
      orderBy: [{ status: "asc" }, { createdAt: "asc" }],
      include: { item: { select: { id: true, snapshotName: true, snapshotSku: true, unit: true, requiredQuantity: true, mrp: true, currentRate: true, product: { select: { brand: { select: { name: true } } } } } } },
    });
    return rows.map((f) => ({
      ...forecastView(f, f.item.mrp),
      itemId: f.item.id,
      product: f.item.snapshotName,
      sku: f.item.snapshotSku,
      company: f.item.product?.brand?.name ?? null,
      unit: f.item.unit,
      need: f.item.requiredQuantity,
      mrp: f.item.mrp,
      maxRate: f.item.currentRate ? Number(f.item.currentRate) : null,
    }));
  }

  /** All supplier invoices (closed lists). status=pending|confirmed|all */
  @Get("admin/buying/invoices")
  async list(@Req() req: Request, @Query("status") status = "all", @Query("listId") listId?: string, @Query("vendorId") vendorId?: string) {
    await admin(req);
    const where: Prisma.SupplierOfferWhereInput = {};
    if (listId) where.item = { procurementId: listId };
    if (vendorId) where.vendorId = vendorId;
    const all = await invoices(where);
    return status === "pending" ? all.filter((i) => i.status === "PENDING") : status === "confirmed" ? all.filter((i) => i.status === "CONFIRMED") : all;
  }

  /**
   * Goods checked at the office: confirm the invoice. Each line: how many arrived (default all).
   * Arrived → stock + moving-average cost + supplier ledger at the invoice rate. The rest → short.
   * Body: { listId, vendorId, lines: [{ offerId, received, requestId (uuid) }] }
   */
  @Post("admin/buying/invoices/confirm")
  async confirm(
    @Req() req: Request,
    @Body() b: { listId: string; vendorId: string; lines: { offerId: string; received: number; requestId: string }[] },
  ) {
    const actorId = await admin(req);
    if (!Array.isArray(b.lines) || !b.lines.length) throw new BadRequestException("Nothing to confirm.");
    for (const l of b.lines) {
      if (!Number.isSafeInteger(l.received) || l.received < 0) throw new BadRequestException("Received: whole number, 0 or more.");
      if (l.received > 0 && !UUID.test(l.requestId)) throw new BadRequestException("Bad request id.");
    }
    await prisma.$transaction(
      async (tx: Tx) => {
        await tx.$queryRaw`SELECT id FROM "Procurement" WHERE id=${b.listId} FOR UPDATE`;
        const list = await tx.procurement.findUnique({ where: { id: b.listId }, select: { state: true } });
        if (!list) throw new NotFoundException();
        if (list.state !== "CLOSED") throw new ConflictException("Close the buying list first.");
        for (const l of b.lines) {
          const o = await tx.supplierOffer.findUnique({
            where: { id: l.offerId },
            select: { vendorId: true, allocated: true, shortQuantity: true, item: { select: { procurementId: true } }, entries: { where: { exchangeId: null }, select: { id: true, quantity: true } } },
          });
          if (!o || o.vendorId !== b.vendorId || o.item.procurementId !== b.listId) throw new BadRequestException("A line does not belong to this invoice.");
          // a retried confirm (same requestId) is not counted twice
          if (l.received > 0 && o.entries.some((e) => e.id === l.requestId)) continue;
          const got = o.entries.reduce((s, e) => s + (e.quantity ?? 0), 0);
          const outstanding = Math.max(0, o.allocated - o.shortQuantity - got);
          if (l.received > outstanding) throw new ConflictException(`Received is more than the ${outstanding} still due on a line.`);
          if (l.received > 0) await receiveOffer(tx, { offerId: l.offerId, quantity: l.received, requestId: l.requestId, actorId });
          // whatever did not come is short (it shows in history and is bought again on the next list)
          if (outstanding - l.received > 0)
            await tx.supplierOffer.update({ where: { id: l.offerId }, data: { shortQuantity: { increment: outstanding - l.received } } });
        }
      },
      { timeout: 60000 },
    );
    const [inv] = await invoices({ vendorId: b.vendorId, item: { procurementId: b.listId } });
    await publish("suppliers", "buying", { reason: "invoice" });
    return inv;
  }
}
