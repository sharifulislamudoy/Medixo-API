// src/home/home-sections.ts
// Which products go in which section of the customer home page, and in what order. No database here.
//
//   Trending          most boxes ordered in the last 30 days (topped up from all-time orders)
//   Profitable        at least X% off MRP, or products the admin picked
//   New arrivals      newest first
//   Brand leaders     the best-selling product of each generic that several companies make, or picked
//   Special offers    biggest discounts not already under Profitable, or picked
//   Purchased         what this shop ordered before, latest first
//   One section per category, except Medicine
import type { ProductCategory } from "@prisma/client";

export const SECTION_SIZE = 20;
/** Special offers fills itself with only a few until the admin picks */
const AUTO_OFFERS = 10;
export const DEFAULT_MIN_DISCOUNT = 40;

export const BLOCK_KEYS = ["PROFITABLE", "BRAND_LEADER", "SPECIAL_OFFER"] as const;
export type BlockKey = (typeof BLOCK_KEYS)[number];
export type Block = { key: BlockKey; isVisible: boolean; mode: "AUTO" | "PICK"; minDiscount: number; productIds: string[] };

export const CATEGORY_LABELS: Record<ProductCategory, string> = {
  MEDICINE: "Medicine",
  SURGICAL: "Surgical",
  HERBAL: "Herbal & Unani",
  EYE_DROPS: "Eye Drop",
  INJECTABLE: "Injectable",
  OTC: "OTC",
  DIABETES_CARE: "Diabetes Care",
  SOAP_SHAMPOO: "Soap & Shampoo",
  CONDOMS: "Condoms",
  CARDIAC: "Cardiac",
  MEDI_DEVICE: "Medi Device",
  UPDATE_CAMPAIGN: "Update Campaign",
  OTHER: "Other",
};
/** Order of the category circles: the keys above, as written */
const CATEGORY_ORDER = Object.keys(CATEGORY_LABELS) as ProductCategory[];

/** A product customers can see (light: no name or photo) */
export type HomeProduct = {
  id: string;
  category: ProductCategory;
  brandId: string | null;
  genericId: string | null;
  mrp: number;
  sellPrice: number;
  availability: boolean;
  createdAt: Date;
};
export type Sales = Map<string, { recent: number; halfYear: number; total: number }>;
export type HomeSectionIds = { key: string; title: string; href: string | null; ids: string[] };

/** Same rounding as the "% OFF" label on the product card */
export const discountOf = (p: { mrp: number; sellPrice: number }) =>
  p.mrp > p.sellPrice ? Math.round(((p.mrp - p.sellPrice) / p.mrp) * 100) : 0;

export function categoryCounts(products: HomeProduct[]) {
  const count = new Map<ProductCategory, number>();
  for (const p of products) count.set(p.category, (count.get(p.category) ?? 0) + 1);
  return CATEGORY_ORDER.filter((c) => count.has(c)).map((c) => ({ category: c, label: CATEGORY_LABELS[c], count: count.get(c)! }));
}

export function buildSections(products: HomeProduct[], sales: Sales, purchased: string[], blocks: Block[]): HomeSectionIds[] {
  const visible = new Map(products.map((p) => [p.id, p]));
  const orderable = products.filter((p) => p.availability);
  const sold = (p: HomeProduct, k: "recent" | "halfYear" | "total") => sales.get(p.id)?.[k] ?? 0;
  const newest = (a: HomeProduct, b: HomeProduct) => b.createdAt.getTime() - a.createdAt.getTime() || a.id.localeCompare(b.id);
  const ids = (list: HomeProduct[], n = SECTION_SIZE) => list.slice(0, n).map((p) => p.id);
  const block = (key: BlockKey) => blocks.find((b) => b.key === key)!;
  const picked = (b: Block) => b.productIds.filter((id) => visible.has(id));

  const trending = orderable
    .filter((p) => sold(p, "total") > 0)
    .sort((a, b) => sold(b, "recent") - sold(a, "recent") || sold(b, "total") - sold(a, "total") || newest(a, b));

  const byDiscount = [...orderable].sort((a, b) => discountOf(b) - discountOf(a) || sold(b, "total") - sold(a, "total") || newest(a, b));
  const profitable = block("PROFITABLE");
  const profitableIds = profitable.mode === "PICK" ? picked(profitable) : ids(byDiscount.filter((p) => discountOf(p) > 0 && discountOf(p) >= profitable.minDiscount));

  const leaders = block("BRAND_LEADER");
  const offers = block("SPECIAL_OFFER");
  const shownAsProfitable = new Set(profitable.isVisible ? profitableIds : []);
  const autoOffers = () => ids(byDiscount.filter((p) => discountOf(p) > 0 && !shownAsProfitable.has(p.id)), AUTO_OFFERS);

  const category = (c: ProductCategory, title = CATEGORY_LABELS[c]): HomeSectionIds => ({
    key: c,
    title,
    href: `/products?category=${c}`,
    ids: ids(orderable.filter((p) => p.category === c).sort((a, b) => sold(b, "total") - sold(a, "total") || newest(a, b))),
  });
  const placed: ProductCategory[] = ["MEDICINE", "OTC", "HERBAL", "SOAP_SHAMPOO", "SURGICAL"];

  return [
    { key: "TRENDING", title: "Trending Products", href: null, ids: ids(trending) },
    {
      key: "PROFITABLE",
      title: "Profitable Products",
      href: profitable.mode === "AUTO" ? `/products?discount=${profitable.minDiscount}` : null,
      ids: profitable.isVisible ? profitableIds : [],
    },
    { key: "NEW_ARRIVALS", title: "New Arrivals", href: null, ids: ids([...orderable].sort(newest)) },
    { key: "BRAND_LEADER", title: "Brand Leader Products", href: null, ids: !leaders.isVisible ? [] : leaders.mode === "PICK" ? picked(leaders) : ids(brandLeaders(orderable, sales)) },
    category("OTC", "Over the Counter (OTC)"),
    { key: "SPECIAL_OFFER", title: "Special Offers", href: null, ids: !offers.isVisible ? [] : offers.mode === "PICK" ? picked(offers) : autoOffers() },
    category("HERBAL"),
    { key: "PURCHASED", title: "Your Purchased Products", href: "/reorder", ids: purchased.filter((id) => visible.has(id)).slice(0, SECTION_SIZE) },
    category("SOAP_SHAMPOO"),
    ...CATEGORY_ORDER.filter((c) => !placed.includes(c)).map((c) => category(c)),
    category("SURGICAL"),
  ].filter((s) => s.ids.length > 0);
}

/**
 * "Brand leader" in pharmacy trade: the brand that sells most among all brands of the same generic.
 * Only generics made by two or more companies count (otherwise there is nothing to lead).
 */
export function brandLeaders(products: HomeProduct[], sales: Sales): HomeProduct[] {
  const companies = new Map<string, Set<string>>();
  const best = new Map<string, HomeProduct>();
  const units = (p: HomeProduct) => sales.get(p.id)?.halfYear ?? 0;
  for (const p of products) {
    if (!p.genericId || !p.brandId) continue;
    companies.set(p.genericId, (companies.get(p.genericId) ?? new Set()).add(p.brandId));
    const top = best.get(p.genericId);
    if (units(p) > 0 && (!top || units(p) > units(top))) best.set(p.genericId, p);
  }
  return [...best.values()].filter((p) => companies.get(p.genericId!)!.size > 1).sort((a, b) => units(b) - units(a));
}
