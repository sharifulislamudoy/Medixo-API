// src/lib/invoice.ts
// The ONLY place where an order's money and its stock effect are worked out.
// Every screen and every change (customer edit, admin edit, delivery missing/return, cancel, delete)
// goes through these functions, so the numbers can never disagree.
//
// Money is counted in paisa (whole numbers) and rounded exactly once, so there are no 0.0000001 errors.
//
// What happens to each ordered box (one and only one of these):
//   kept          -> customer keeps it and pays for it
//   short         -> we could not buy it            (our side: customer still gets the offer)
//   missing       -> bought but left out in packing (our side: customer still gets the offer)
//   faultReturn   -> returned because of our mistake (wrong item, damaged, near expiry)
//   returned      -> customer returned it by choice (customer side: no offer on it)
//
// Offer rule (agreed):
//   gets the offer?  (ordered amount - customer returns) > 4000
//   how much?        offer % x (amount of the boxes the customer keeps)
import type { OrderStatus, Prisma, StockMovementType } from "@prisma/client";
import { moveStock, customerLabel } from "./stock";

type Tx = Prisma.TransactionClient;

/** Offer only when (ordered - customer returns) is ABOVE this amount (same as the existing "> 4000" rule). */
export const OFFER_MIN_AMOUNT = 4000;
/** Offer given when an order is processed above OFFER_MIN_AMOUNT. */
export const OFFER_PERCENT = 1;
/** Processing cancels orders of this amount or less (existing rule). */
export const MIN_ORDER_AMOUNT = 500;

export const toPaisa = (taka: number) => Math.round(taka * 100);
export const toTaka = (paisa: number) => paisa / 100;
/** Cleans a price like 55.00000000000001 to 55 */
export const cleanMoney = (taka: number) => toTaka(toPaisa(taka));

export type LineQty = {
  quantity: number;
  price: number;
  shortQuantity: number;
  missingQuantity: number;
  returnedQuantity: number;
  faultReturnQuantity: number;
};

/** Boxes the customer keeps and pays for */
export const keptQty = (l: LineQty) =>
  l.quantity - l.shortQuantity - l.missingQuantity - l.returnedQuantity - l.faultReturnQuantity;

/** Boxes of this line that are out of our stock right now (a cancelled order holds nothing). */
export const stockHeld = (status: OrderStatus, l: LineQty) => (status === "CANCELLED" ? 0 : keptQty(l));

/** Throws if a line's numbers are impossible (negative, fractions, or more taken out than ordered). */
export function assertLine(l: LineQty, name = "item") {
  const parts = [l.quantity, l.shortQuantity, l.missingQuantity, l.returnedQuantity, l.faultReturnQuantity];
  if (parts.some((n) => !Number.isSafeInteger(n) || n < 0))
    throw new InvoiceError(`${name}: quantities must be whole numbers, not negative.`);
  if (l.quantity < 1) throw new InvoiceError(`${name}: quantity must be at least 1.`);
  if (keptQty(l) < 0)
    throw new InvoiceError(
      `${name}: not found + missing + returned (${l.quantity - keptQty(l)}) is more than ordered (${l.quantity}).`,
    );
}

export class InvoiceError extends Error {
  status = 400;
}

export type Invoice = {
  /** every ordered box x price */
  gross: number;
  /** short + missing + faultReturn (our side) */
  ourSide: number;
  /** customer's own returns */
  customerReturns: number;
  /** boxes the customer keeps */
  billed: number;
  /** gross - customer returns: decides if the offer applies */
  offerBase: number;
  offerApplies: boolean;
  discount: number;
  /** amount the customer pays */
  total: number;
};

/** Pure calculation, in paisa. Same input always gives the same result. */
export function calcInvoicePaisa(lines: LineQty[], offerPercent: number) {
  let gross = 0;
  let ourSide = 0;
  let customerReturns = 0;
  for (const l of lines) {
    const p = toPaisa(l.price);
    gross += p * l.quantity;
    ourSide += p * (l.shortQuantity + l.missingQuantity + l.faultReturnQuantity);
    customerReturns += p * l.returnedQuantity;
  }
  const billed = gross - ourSide - customerReturns;
  const offerBase = gross - customerReturns;
  const offerApplies = offerPercent > 0 && offerBase > toPaisa(OFFER_MIN_AMOUNT) && billed > 0;
  const discount = offerApplies ? Math.round((billed * offerPercent) / 100) : 0;
  return { gross, ourSide, customerReturns, billed, offerBase, offerApplies, discount, total: billed - discount };
}

/** Same as calcInvoicePaisa, in taka (for API responses and screens). */
export function calcInvoice(lines: LineQty[], offerPercent: number): Invoice {
  const p = calcInvoicePaisa(lines, offerPercent);
  return {
    gross: toTaka(p.gross),
    ourSide: toTaka(p.ourSide),
    customerReturns: toTaka(p.customerReturns),
    billed: toTaka(p.billed),
    offerBase: toTaka(p.offerBase),
    offerApplies: p.offerApplies,
    discount: toTaka(p.discount),
    total: toTaka(p.total),
  };
}

const lineSelect = {
  id: true,
  productId: true,
  quantity: true,
  price: true,
  shortQuantity: true,
  missingQuantity: true,
  returnedQuantity: true,
  faultReturnQuantity: true,
} as const;

/** Recalculates and saves an order's totals from its lines. Call after ANY line change. */
export async function recalcOrder(tx: Tx, orderId: string) {
  const order = await tx.order.findUniqueOrThrow({
    where: { id: orderId },
    select: { offerPercent: true, items: { select: lineSelect } },
  });
  const inv = calcInvoice(order.items, order.offerPercent);
  await tx.order.update({
    where: { id: orderId },
    data: { originalTotal: inv.gross, discountAmount: inv.discount, totalAmount: inv.total },
  });
  return inv;
}

type StockLine = LineQty & { productId: string };

/**
 * Moves stock for the difference between two states of the same order.
 * Stock out = boxes the customer keeps (cancelled order = 0). Everything else is back with us.
 * So: an order takes stock, and short / missing / returned / cancelled boxes give it back, exactly once.
 */
export async function syncOrderStock(
  tx: Tx,
  order: { invoiceNo: string; customerName: string; customerShopName?: string | null },
  before: { status: OrderStatus; lines: StockLine[] },
  after: { status: OrderStatus; lines: StockLine[] },
  note: string,
) {
  const held = (state: { status: OrderStatus; lines: StockLine[] }) => {
    const m = new Map<string, number>();
    for (const l of state.lines) m.set(l.productId, (m.get(l.productId) || 0) + stockHeld(state.status, l));
    return m;
  };
  const sum = (state: { lines: StockLine[] }, productId: string, f: (l: StockLine) => number) =>
    state.lines.filter((l) => l.productId === productId).reduce((s, l) => s + f(l), 0);

  const b = held(before);
  const a = held(after);
  const products = new Set([...b.keys(), ...a.keys()]);
  for (const productId of products) {
    const change = (b.get(productId) || 0) - (a.get(productId) || 0); // + = comes back to stock
    if (!change) continue;
    // Name the movement after what changed, so the product stock history reads clearly
    const diff = (f: (l: StockLine) => number) => sum(after, productId, f) - sum(before, productId, f);
    const changed = {
      SHORT: diff((l) => l.shortQuantity),
      MISSING: diff((l) => l.missingQuantity),
      SELL_RETURN: diff((l) => l.returnedQuantity + l.faultReturnQuantity),
      QTY: diff((l) => l.quantity),
    };
    let type: StockMovementType = "SELL_EDIT";
    if (before.status !== after.status && (before.status === "CANCELLED" || after.status === "CANCELLED"))
      type = after.status === "CANCELLED" ? "SELL_CANCEL" : "SELL_EDIT";
    else if (changed.QTY === 0) {
      const only = Object.entries(changed).filter(([k, v]) => k !== "QTY" && v !== 0);
      if (only.length === 1) type = only[0][0] as StockMovementType;
    }
    await moveStock(tx, {
      productId,
      change,
      type,
      reference: order.invoiceNo,
      party: customerLabel(order),
      note,
    });
  }
}
