// src/lib/bulk-price.ts
// Bulk price rules: work out the new sell price for many products at once.
// Pure functions (no database) so the preview and the real change use exactly the same maths.
// All money is worked in paisa and rounded to the paisa.
import { toPaisa, toTaka } from "./invoice";
import { floorPaisa } from "./pricing";

/**
 * mode   basis      meaning
 * set    offMrp     sell = MRP − X%                      ("all MEDICINE at 18% off MRP")
 * set    margin     sell = cost + X%                     (margin on cost)
 * up     offMrp     discount from MRP X points bigger    (18% → 19%: price goes DOWN)
 * down   offMrp     discount from MRP X points smaller   (18% → 17%: price goes UP)
 * up     margin     margin on cost X points higher       (price goes up)
 * down   margin     margin on cost X points lower        (price goes down)
 * up     sellPrice  sell price X% higher
 * down   sellPrice  sell price X% lower
 */
export type BulkMode = "set" | "up" | "down";
export type BulkBasis = "offMrp" | "margin" | "sellPrice";
export type BulkAction = { mode: BulkMode; basis: BulkBasis; value: number };

export type BulkProduct = {
  id: string;
  mrp: number;
  costPrice: number;
  sellPrice: number;
  /** minimum profit on cost, % (the price never goes under cost + this) */
  minMargin: number;
};

export type BulkOutcome =
  | { kind: "change"; newPrice: number; cappedAtMrp: boolean; raisedToMin: boolean }
  | { kind: "same" }
  | { kind: "skip"; reason: SkipReason };

export type SkipReason = "NO_MRP" | "NO_COST" | "NO_PRICE" | "ZERO" | "COST_TOO_HIGH";

export class BulkInputError extends Error {}

export function checkAction(a: unknown): BulkAction {
  const x = a as Partial<BulkAction>;
  const modes: BulkMode[] = ["set", "up", "down"];
  const bases: BulkBasis[] = ["offMrp", "margin", "sellPrice"];
  if (!x || !modes.includes(x.mode as BulkMode) || !bases.includes(x.basis as BulkBasis))
    throw new BulkInputError("Choose what to change.");
  if (x.mode === "set" && x.basis === "sellPrice") throw new BulkInputError("Sell price can only be raised or lowered by a %.");
  const value = Number(x.value);
  if (!Number.isFinite(value) || value < 0) throw new BulkInputError("Enter a percentage of 0 or more.");
  if (x.mode !== "set" && value === 0) throw new BulkInputError("Enter a percentage above 0.");
  if (x.basis === "offMrp" && value >= 100) throw new BulkInputError("Discount from MRP must be below 100%.");
  if (x.basis === "sellPrice" && x.mode === "down" && value >= 100) throw new BulkInputError("Cannot lower a price by 100% or more.");
  if (value > 1000) throw new BulkInputError("Percentage is too large.");
  return { mode: x.mode as BulkMode, basis: x.basis as BulkBasis, value: Math.round(value * 100) / 100 };
}

export function describeAction(a: BulkAction) {
  const v = `${a.value}%`;
  if (a.basis === "offMrp")
    return a.mode === "set"
      ? `Discount from MRP set to ${v}`
      : `Discount from MRP ${a.mode === "up" ? "increased" : "reduced"} by ${a.value} point(s)`;
  if (a.basis === "margin")
    return a.mode === "set" ? `Margin on cost set to ${v}` : `Margin on cost ${a.mode === "up" ? "raised" : "lowered"} by ${a.value} point(s)`;
  return `Sell price ${a.mode === "up" ? "raised" : "lowered"} by ${v}`;
}

/**
 * New price for one product.
 * - never above MRP (capped, and reported)
 * - never under cost + minimum profit: raised to that minimum (and reported)
 * - when cost + minimum is above MRP, the product is left alone (no allowed price)
 * - products missing the number the rule needs are skipped, never guessed
 */
export function bulkPriceFor(p: BulkProduct, a: BulkAction): BulkOutcome {
  const mrp = toPaisa(p.mrp);
  const cost = toPaisa(p.costPrice);
  const sell = toPaisa(p.sellPrice);
  let next: number;
  if (a.basis === "offMrp") {
    if (mrp <= 0) return { kind: "skip", reason: "NO_MRP" };
    if (a.mode === "set") next = Math.round((mrp * (100 - a.value)) / 100);
    else {
      if (sell <= 0) return { kind: "skip", reason: "NO_PRICE" };
      // one discount point = 1% of MRP
      const step = (mrp * a.value) / 100;
      next = Math.round(a.mode === "up" ? sell - step : sell + step);
    }
  } else if (a.basis === "margin") {
    if (cost <= 0) return { kind: "skip", reason: "NO_COST" };
    if (a.mode === "set") next = Math.round((cost * (100 + a.value)) / 100);
    else {
      if (sell <= 0) return { kind: "skip", reason: "NO_PRICE" };
      // one margin point = 1% of cost
      const step = (cost * a.value) / 100;
      next = Math.round(a.mode === "up" ? sell + step : sell - step);
    }
  } else {
    if (sell <= 0) return { kind: "skip", reason: "NO_PRICE" };
    next = Math.round((sell * (a.mode === "up" ? 100 + a.value : 100 - a.value)) / 100);
  }
  let cappedAtMrp = false;
  if (mrp > 0 && next > mrp) {
    next = mrp;
    cappedAtMrp = true;
  }
  let raisedToMin = false;
  if (cost > 0) {
    const floor = floorPaisa(cost, p.minMargin);
    if (mrp > 0 && floor > mrp) return { kind: "skip", reason: "COST_TOO_HIGH" };
    if (next < floor) {
      next = floor;
      raisedToMin = true;
      cappedAtMrp = false;
    }
  }
  if (next <= 0) return { kind: "skip", reason: "ZERO" };
  if (next === sell) return { kind: "same" };
  return { kind: "change", newPrice: toTaka(next), cappedAtMrp, raisedToMin };
}

export const SKIP_TEXT: Record<SkipReason, string> = {
  NO_MRP: "No MRP",
  NO_COST: "No cost",
  NO_PRICE: "No sell price yet",
  ZERO: "Price would be 0",
  COST_TOO_HIGH: "Cost too close to MRP",
};
