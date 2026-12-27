// What customers read when a banner, a promotion popup or a personal offer is published.
import type { Advertisement, CustomerOffer, PromotionModal } from "@prisma/client";
import { notifyCustomers, type CustomerMessageInput } from "./customer-messages";

export const bannerMessage = (ad: Advertisement): CustomerMessageInput => ({
  kind: "BANNER",
  sourceId: ad.id,
  title: ad.title,
  body: ad.description?.trim() || "New offer on Medixo. Tap to see it.",
  link: ad.category === "ANNOUNCEMENT" ? `/advertisement/${ad.slug}` : ad.hyperlink || "/advertisement",
  imageUrl: ad.imageUrl,
});
export const announceBanner = (ad: Advertisement) => notifyCustomers(bannerMessage(ad));

export const promotionMessage = (p: PromotionModal): CustomerMessageInput => ({
  kind: "PROMOTION",
  sourceId: p.id,
  title: p.title,
  body: "New offer on Medixo. Tap to see it.",
  link: p.hyperlink,
  imageUrl: p.imageUrl,
});
export const announcePromotion = (p: PromotionModal) => notifyCustomers(promotionMessage(p));

const day = (d: Date) => d.toLocaleDateString("en-GB", { day: "numeric", month: "short", timeZone: "Asia/Dhaka" });

export function announcePersonalOffer(o: CustomerOffer, productNames: string[]) {
  // endsAt = start of the day after the last day
  const last = day(new Date(o.endsAt.getTime() - 1));
  const when = o.startsAt > new Date() ? `Order from ${day(o.startsAt)} to ${last}.` : `Order by ${last}.`;
  const more = productNames.length - 3;
  const on =
    o.kind === "PRODUCT"
      ? `Extra ${o.percent}% off ${productNames.slice(0, 3).join(", ")}${more > 0 ? ` and ${more} more` : ""}`
      : `${o.percent}% off ${o.minAmount ? `orders above ৳${o.minAmount.toLocaleString("en-IN")}` : "your order"}`;
  return notifyCustomers({ kind: "PERSONAL_OFFER", sourceId: o.id, userId: o.userId, title: "Special offer for you", body: `${on}. ${when}`, link: "/products" });
}
