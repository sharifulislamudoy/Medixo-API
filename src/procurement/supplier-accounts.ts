import { addToAverageCost } from "../lib/avg-cost";
import {
  BadRequestException,
  Body,
  ConflictException,
  Controller,
  ForbiddenException,
  Get,
  NotFoundException,
  Param,
  Post,
  Req,
} from "@nestjs/common";
import { Prisma } from "@prisma/client";
import type { Request } from "express";
import { prisma } from "../lib/prisma";
import { moveStock } from "../lib/stock";
import { updateReferenceCost } from "../lib/pricing";
import { authenticate } from "../transport";
import { vendorSession } from "./vendor-auth";
import { vendorData, VendorInputError, vendorProfileSelect } from "../lib/vendor-profile";

/**
 * Goods from a supplier list arrived: ledger entry (what we owe), stock up, moving-average cost,
 * reference cost. Same requestId twice = counted once. Used by "Receive" and by "Confirm invoice".
 */
export async function receiveOffer(
  tx: Prisma.TransactionClient,
  { offerId: id, quantity, requestId, actorId }: { offerId: string; quantity: number; requestId: string; actorId: string },
) {
  const b = { quantity };
  const offer = await tx.supplierOffer.findUnique({
    where: { id },
    include: { item: { select: { productId: true, procurement: { select: { prNumber: true } } } } },
  });
  if (!offer) throw new NotFoundException();
  await tx.$queryRaw`SELECT id FROM "Vendor" WHERE id=${offer.vendorId} FOR UPDATE`;
  const existing = await tx.supplierEntry.findUnique({
    where: { id: requestId },
  });
  if (existing) {
    if (existing.offerId !== id || existing.quantity !== b.quantity)
      throw new ConflictException("Reference already used.");
    return { id: existing.id };
  }
  const received = await tx.supplierEntry.aggregate({
    where: { offerId: id, exchangeId: null },
    _sum: { quantity: true },
  });
  // only the boxes this supplier won (cheapest first), minus boxes marked "not coming"
  if ((received._sum.quantity ?? 0) + b.quantity > offer.allocated - offer.shortQuantity)
    throw new ConflictException("Received quantity is more than this supplier was given.");
  const entry = await tx.supplierEntry.create({
    data: {
      id: requestId,
      actorId,
      vendorId: offer.vendorId,
      offerId: id,
      quantity: b.quantity,
      amount: offer.rate.times(b.quantity),
    },
    select: { id: true },
  });
  // Received goods go into stock (e.g. -20 + 15 received = -5).
  // Same transaction as the receipt, and a retried request returns above, so stock is added exactly once.
  const stock = await moveStock(tx, {
    productId: offer.item.productId,
    change: b.quantity,
    type: "SUPPLIER_RECEIVE",
    reference: offer.item.procurement.prNumber,
    party: offer.vendorName,
  });
  // moving average buying cost (fixed into each order line when it is delivered)
  await addToAverageCost(tx, offer.item.productId, b.quantity, offer.rate.toNumber(), stock);
  // The product's reference cost moves 30% towards this buying rate (used for price alerts only)
  await updateReferenceCost(tx, offer.item.productId, offer.rate.toNumber());
  return { ...entry, stock };
}

async function admin(req: Request) {
  const actor = await authenticate(req);
  if (actor.role !== "ADMIN") throw new ForbiddenException();
  return actor.id;
}

type Tx = Prisma.TransactionClient;
const profile = vendorProfileSelect;
const zero = new Prisma.Decimal(0);
function startOfDhakaDay() {
  const offset = 6 * 3600000;
  return new Date(
    Math.floor((Date.now() + offset) / 86400000) * 86400000 - offset,
  );
}
async function balances(tx: Tx, id: string) {
  const today = startOfDhakaDay();
  const rows = await tx.$queryRaw<
    {
      supply: Prisma.Decimal;
      paid: Prisma.Decimal;
      todaySupply: Prisma.Decimal;
      todayPaid: Prisma.Decimal;
    }[]
  >`
    SELECT coalesce(sum(amount) FILTER (WHERE "offerId" IS NOT NULL),0) AS supply,
           coalesce(sum(amount) FILTER (WHERE "offerId" IS NULL),0) AS paid,
           coalesce(sum(amount) FILTER (WHERE "offerId" IS NOT NULL AND amount > 0 AND "createdAt">=${today}),0) AS "todaySupply",
           coalesce(sum(amount) FILTER (WHERE "offerId" IS NULL AND "createdAt">=${today}),0) AS "todayPaid"
    FROM "SupplierEntry" WHERE "vendorId"=${id}`;
  const { supply, paid, todaySupply, todayPaid } = rows[0];
  // supply already includes exchange credits (negative) and replacements, so due is exact.
  // Today's supply counts only goods received today: a credit for sending boxes back lowers what is payable now.
  const due = supply.minus(paid);
  const payableNow = Prisma.Decimal.max(zero, due.minus(todaySupply));
  return {
    todaySupply,
    todayPaid,
    due,
    payableNow,
    newDue: due.minus(payableNow),
  };
}

function textValue(value: unknown, max: number) {
  if (typeof value !== "string" || value.length > max)
    throw new BadRequestException("Invalid profile or note.");
  return value.trim() || null;
}
function key(value: unknown) {
  if (
    typeof value !== "string" ||
    !/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(value)
  )
    throw new BadRequestException("Invalid transaction reference.");
  return value;
}
async function account(id: string) {
  return prisma.$transaction(
    async (tx) => {
      const vendor = await tx.vendor.findUnique({
        where: { id },
        select: profile,
      });
      if (!vendor) throw new NotFoundException();
      const history = await tx.supplierEntry.findMany({
        where: { vendorId: id },
        take: 100,
        orderBy: [{ createdAt: "desc" }, { id: "desc" }],
        select: {
          id: true,
          quantity: true,
          amount: true,
          note: true,
          createdAt: true,
          offer: {
            select: {
              rate: true,
              item: { select: { snapshotName: true, unit: true } },
            },
          },
        },
      });
      return { vendor, ...(await balances(tx, id)), history };
    },
    { isolationLevel: "RepeatableRead" },
  );
}

@Controller()
export class SupplierAccounts {
  @Get("admin/vendors/:id/account")
  async account(@Req() req: Request, @Param("id") id: string) {
    await admin(req);
    return account(id);
  }

  @Get("supplier/:key/account")
  async own(@Req() req: Request, @Param("key") key: string) {
    // Fixed supplier link: the statement is shown whether buying is open or closed
    if (key !== "live") throw new NotFoundException();
    const session = await vendorSession(req);
    return account(session.vendorId);
  }

  @Post("admin/vendors/:id/profile")
  async save(
    @Req() req: Request,
    @Param("id") id: string,
    @Body() b: Record<string, unknown>,
  ) {
    await admin(req);
    let data;
    try {
      data = vendorData(b, { partial: true }); // only the fields that were sent change
    } catch (e) {
      if (e instanceof VendorInputError) throw new BadRequestException(e.message);
      throw e;
    }
    const merged = { ...(await prisma.vendor.findUniqueOrThrow({ where: { id }, select: profile })), ...data };
    if (merged.accountNumber && !merged.bankName) throw new BadRequestException("Add the bank name for this account number.");
    if (!!merged.mobileBankingType !== !!merged.mobileBankingNumber) throw new BadRequestException("Mobile banking needs both the type and the number.");
    return prisma.vendor.update({ where: { id }, data, select: profile });
  }

  @Post("admin/supplier-offers/:id/receive")
  async receive(
    @Req() req: Request,
    @Param("id") id: string,
    @Body() b: { quantity: number; requestId: string },
  ) {
    const actorId = await admin(req);
    const requestId = key(b.requestId);
    if (!Number.isSafeInteger(b.quantity) || b.quantity < 1)
      throw new BadRequestException("Enter a positive whole quantity.");
    return prisma.$transaction((tx) => receiveOffer(tx, { offerId: id, quantity: b.quantity, requestId, actorId }));
  }

  /**
   * Bad / wrong boxes go back to the supplier for exchange.
   * Stock goes down now, and the supplier's bill goes down by the same boxes x the offer rate.
   * body: { quantity, requestId, note? }
   */
  @Post("admin/supplier-offers/:id/exchange")
  async sendBack(
    @Req() req: Request,
    @Param("id") id: string,
    @Body() b: { quantity: number; requestId: string; note?: string },
  ) {
    const actorId = await admin(req);
    const requestId = key(b.requestId);
    if (!Number.isSafeInteger(b.quantity) || b.quantity < 1)
      throw new BadRequestException("Enter a positive whole quantity.");
    const note = b.note === undefined ? null : textValue(b.note, 300);
    return prisma.$transaction(async (tx) => {
      const offer = await tx.supplierOffer.findUnique({
        where: { id },
        include: { item: { select: { productId: true, procurement: { select: { prNumber: true } } } } },
      });
      if (!offer) throw new NotFoundException();
      await tx.$queryRaw`SELECT id FROM "Vendor" WHERE id=${offer.vendorId} FOR UPDATE`;
      const existing = await tx.supplierExchange.findUnique({ where: { id: requestId } });
      if (existing) {
        if (existing.offerId !== id || existing.quantity !== b.quantity)
          throw new ConflictException("Reference already used.");
        return { id: existing.id };
      }
      // Boxes from this supplier that we still hold: received + replacements - already sent back
      const net = await tx.supplierEntry.aggregate({ where: { offerId: id }, _sum: { quantity: true } });
      if (b.quantity > (net._sum.quantity ?? 0))
        throw new ConflictException(`Only ${net._sum.quantity ?? 0} received boxes from this supplier can be sent back.`);
      await tx.supplierExchange.create({
        data: {
          id: requestId,
          offerId: id,
          vendorId: offer.vendorId,
          productId: offer.item.productId,
          quantity: b.quantity,
          rate: offer.rate,
          note,
          actorId,
        },
      });
      await tx.supplierEntry.create({
        data: {
          id: `${requestId}:out`,
          actorId,
          vendorId: offer.vendorId,
          offerId: id,
          exchangeId: requestId,
          quantity: -b.quantity,
          amount: offer.rate.times(b.quantity).negated(),
          note: note ? `Sent back for exchange: ${note}` : "Sent back for exchange",
        },
      });
      const stock = await moveStock(tx, {
        productId: offer.item.productId,
        change: -b.quantity,
        type: "SUPPLIER_EXCHANGE_OUT",
        reference: offer.item.procurement.prNumber,
        party: offer.vendorName,
        note: note ?? "Sent back to supplier for exchange",
      });
      return { id: requestId, stock };
    });
  }

  /** Replacement boxes arrived: stock up, supplier bill up by the same rate. body: { quantity, requestId } */
  @Post("admin/supplier-exchanges/:id/replace")
  async replaced(
    @Req() req: Request,
    @Param("id") id: string,
    @Body() b: { quantity: number; requestId: string },
  ) {
    const actorId = await admin(req);
    const requestId = key(b.requestId);
    if (!Number.isSafeInteger(b.quantity) || b.quantity < 1)
      throw new BadRequestException("Enter a positive whole quantity.");
    return prisma.$transaction(async (tx) => {
      const ex = await tx.supplierExchange.findUnique({
        where: { id },
        include: { offer: { select: { vendorName: true, item: { select: { procurement: { select: { prNumber: true } } } } } } },
      });
      if (!ex) throw new NotFoundException();
      await tx.$queryRaw`SELECT id FROM "Vendor" WHERE id=${ex.vendorId} FOR UPDATE`;
      const done = await tx.supplierEntry.findUnique({ where: { id: requestId } });
      if (done) {
        if (done.exchangeId !== id || done.quantity !== b.quantity) throw new ConflictException("Reference already used.");
        return { id: done.id };
      }
      if (ex.status !== "OPEN") throw new ConflictException("This exchange is already closed.");
      if (ex.replacedQuantity + b.quantity > ex.quantity)
        throw new ConflictException(`Only ${ex.quantity - ex.replacedQuantity} boxes are still waiting for replacement.`);
      const replacedQuantity = ex.replacedQuantity + b.quantity;
      // Claim: a parallel save of the same exchange fails here instead of counting twice
      await tx.supplierExchange.update({
        where: { id, replacedQuantity: ex.replacedQuantity, status: "OPEN" },
        data: {
          replacedQuantity,
          ...(replacedQuantity === ex.quantity ? { status: "DONE", closedAt: new Date() } : {}),
        },
      });
      await tx.supplierEntry.create({
        data: {
          id: requestId,
          actorId,
          vendorId: ex.vendorId,
          offerId: ex.offerId,
          exchangeId: id,
          quantity: b.quantity,
          amount: ex.rate.times(b.quantity),
          note: "Replacement received",
        },
      });
      const stock = await moveStock(tx, {
        productId: ex.productId,
        change: b.quantity,
        type: "SUPPLIER_EXCHANGE_IN",
        reference: ex.offer.item.procurement.prNumber,
        party: ex.offer.vendorName,
        note: "Replacement from supplier",
      });
      await addToAverageCost(tx, ex.productId, b.quantity, ex.rate.toNumber(), stock);
      return { id: requestId, stock };
    });
  }

  /** No (more) replacement coming: the boxes not replaced stay as a credit on the supplier's bill. */
  @Post("admin/supplier-exchanges/:id/close")
  async closeExchange(@Req() req: Request, @Param("id") id: string) {
    await admin(req);
    const ex = await prisma.supplierExchange.findUnique({ where: { id } });
    if (!ex) throw new NotFoundException();
    if (ex.status !== "OPEN") return { id, status: ex.status };
    await prisma.supplierExchange.update({ where: { id, status: "OPEN" }, data: { status: "CREDITED", closedAt: new Date() } });
    return { id, status: "CREDITED" };
  }

  @Post("admin/vendors/:id/payments")
  async pay(
    @Req() req: Request,
    @Param("id") id: string,
    @Body() b: { amount: string; note: string; requestId: string },
  ) {
    const actorId = await admin(req);
    const requestId = key(b.requestId);
    if (
      typeof b.amount !== "string" ||
      !/^\d{1,22}(\.\d{1,2})?$/.test(b.amount)
    )
      throw new BadRequestException("Invalid payment amount.");
    const amount = new Prisma.Decimal(b.amount);
    if (amount.lte(0))
      throw new BadRequestException("Payment must be positive.");
    const note = textValue(b.note ?? "", 500);
    return prisma.$transaction(async (tx) => {
      const vendors = await tx.$queryRaw<
        { id: string }[]
      >`SELECT id FROM "Vendor" WHERE id=${id} FOR UPDATE`;
      if (!vendors.length) throw new NotFoundException();
      const existing = await tx.supplierEntry.findUnique({
        where: { id: requestId },
      });
      if (existing) {
        if (
          existing.vendorId !== id ||
          existing.offerId !== null ||
          !existing.amount.eq(amount) ||
          existing.note !== note
        )
          throw new ConflictException("Reference already used.");
        return { id: existing.id };
      }
      if (amount.gt((await balances(tx, id)).due))
        throw new ConflictException(
          "Payment exceeds outstanding procurement dues.",
        );
      return tx.supplierEntry.create({
        data: { id: requestId, vendorId: id, actorId, amount, note },
        select: { id: true },
      });
    });
  }
}
