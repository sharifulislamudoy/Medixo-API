// src/checkout/checkout.controller.ts — what the shop will pay, shown on the checkout page before ordering
//   POST me/checkout/preview {items:[{id, quantity}], deliveryDay?, deliverySlot?}   also the order limit of each product
//   GET  me/checkout/delivery   the delivery address and the days / slots the shop can choose
// Uses the same offer rules as processing (decideOffers) and the same invoice maths (calcInvoicePaisa),
// so the numbers match the invoice. Only this bag is counted: other orders of today are added together
// when we process them, which can only keep or raise the discount.
import { BadRequestException, Body, Controller, ForbiddenException, Get, Post, Req } from "@nestjs/common";
import type { Request } from "express";
import { prisma } from "../lib/prisma";
import { authenticate } from "../transport";
import { calcInvoicePaisa, cleanMoney, toPaisa, toTaka } from "../lib/invoice";
import { decideOffers, getAppSettings } from "../lib/offers";
import { orderLimits } from "../lib/order-limit";
import { deliveryOptions, readDay, readSlot, slotCutoffs } from "../lib/delivery-slot";

@Controller("me/checkout")
export class CheckoutController {
  @Get("delivery")
  async delivery(@Req() req: Request) {
    const u = await authenticate(req);
    if (u.role !== "SHOP_OWNER") throw new ForbiddenException();
    const [user, settings] = await Promise.all([
      prisma.user.findUniqueOrThrow({ where: { id: u.id }, select: { name: true, shopName: true, phone: true, address: true } }),
      prisma.siteSettings.findFirst(),
    ]);
    const cutoffs = slotCutoffs(settings);
    return { address: user, days: deliveryOptions(new Date(), cutoffs), cutoffs };
  }

  @Post("preview")
  async preview(@Req() req: Request, @Body() b: { items?: unknown; deliveryDay?: unknown; deliverySlot?: unknown }) {
    const u = await authenticate(req);
    if (u.role !== "SHOP_OWNER") throw new ForbiddenException();
    const raw = Array.isArray(b?.items) ? b.items : [];
    const items = raw
      .filter((i): i is { id: string; quantity: number } => !!i && typeof i.id === "string" && Number.isSafeInteger(i.quantity) && i.quantity > 0)
      .slice(0, 500);
    if (!items.length) throw new BadRequestException("The bag is empty.");
    const products = await prisma.product.findMany({ where: { id: { in: items.map((i) => i.id) } }, select: { id: true, sellPrice: true, status: true } });
    const byId = new Map(products.map((p) => [p.id, p]));
    const lines = items
      .filter((i) => byId.get(i.id)?.status)
      .map((i) => ({
        productId: i.id,
        quantity: i.quantity,
        price: cleanMoney(byId.get(i.id)!.sellPrice),
        shortQuantity: 0,
        missingQuantity: 0,
        returnedQuantity: 0,
        faultReturnQuantity: 0,
        extraDiscountPercent: 0,
      }));
    const day = readDay(b.deliveryDay);
    const slot = readSlot(b.deliverySlot);
    const limits = await orderLimits(prisma, { userId: u.id, productIds: items.map((i) => i.id), delivery: day && slot ? { deliveryDate: day, deliverySlot: slot } : null });
    const settings = await getAppSettings(prisma);
    const d = await decideOffers(prisma, { userId: u.id, orderDate: new Date(), items: lines }, settings);
    for (const l of lines) l.extraDiscountPercent = d.extraFor.get(l.productId)?.percent ?? 0;
    const inv = calcInvoicePaisa(lines, { offerPercent: d.offerPercent, offerMinAmount: d.offerMinAmount, bonusPercent: d.bonusPercent, personalPercent: d.personalPercent, personalMinAmount: d.personalMinAmount });
    // the next order offer this bag could reach (to nudge: "add ৳X more for 1%")
    const gross = inv.gross;
    const nextOffer =
      settings.orderOfferPercent > d.offerPercent && gross <= toPaisa(settings.orderOfferMin)
        ? { percent: settings.orderOfferPercent, addMore: toTaka(toPaisa(settings.orderOfferMin) - gross + 1) }
        : null;
    return {
      subtotal: toTaka(inv.gross),
      // step 1: order offer (Settings), on the subtotal
      orderOffer: inv.offerDiscount > 0 ? { percent: d.offerPercent, amount: toTaka(inv.offerDiscount), personal: false } : null,
      afterOrderOffer: toTaka(inv.afterOffer),
      // step 2: this shop's personal order offer, on what is left after step 1
      personalOffer: inv.personalDiscount > 0 ? { percent: d.personalPercent, amount: toTaka(inv.personalDiscount), on: toTaka(inv.afterOffer) } : null,
      monthlyOffer: inv.bonusDiscount > 0 ? { percent: d.bonusPercent, amount: toTaka(inv.bonusDiscount) } : null,
      // personal product offers (extra % on some products)
      extraDiscount: inv.extraDiscount > 0 ? toTaka(inv.extraDiscount) : 0,
      discount: toTaka(inv.discount),
      afterDiscount: toTaka(inv.beforeRound),
      round: toTaka(inv.round),
      total: toTaka(inv.total),
      nextOffer,
      limits: [...limits.values()],
    };
  }
}
