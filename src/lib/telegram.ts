// Telegram alerts to the owner: one message per new order, and a warning when a product is ordered
// abnormally much. One bot sends both. Not set up (either variable empty) = nothing is sent.
//
// Env (backend): TELEGRAM_BOT_TOKEN = from @BotFather (secret)
//                TELEGRAM_CHAT_ID   = the chat that gets the alerts (several: comma separated)
// Setup steps: DEPLOY-VERCEL-CLOUDFLARE.md. When is an order abnormal: src/lib/order-surge.ts
//
// Vercel stops a function once it has answered, so callers await these, after the order is saved.
// They never throw and give up after a few seconds: Telegram being down must not fail an order.
import { prisma } from "./prisma";
import { findSurges, type Surge } from "./order-surge";

const SEND_MS = 4000;
const MAX_LINES = 25;

const token = () => (process.env.TELEGRAM_BOT_TOKEN || "").trim();
const chats = () => (process.env.TELEGRAM_CHAT_ID || "").split(",").map((s) => s.trim()).filter(Boolean);
const telegramOn = () => !!token() && chats().length > 0;

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
/** Names are typed by people: cut very long ones, so a message stays under Telegram's 4096 letters */
const name = (s: string, max = 80) => esc(s.length > max ? s.slice(0, max - 1) + "…" : s);
const num = (n: number) => n.toLocaleString("en-US", { maximumFractionDigits: 2 });

async function sendTo(chatId: string, html: string) {
  for (let attempt = 1; attempt <= 2; attempt++) {
    try {
      const r = await fetch(`https://api.telegram.org/bot${token()}/sendMessage`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ chat_id: chatId, text: html, parse_mode: "HTML", link_preview_options: { is_disabled: true } }),
        signal: AbortSignal.timeout(SEND_MS),
      });
      if (r.ok) return;
      console.error("[telegram] not sent:", r.status, (await r.text()).slice(0, 200));
      // wrong token or chat id: trying again does not help
      if (r.status < 500 && r.status !== 429) return;
    } catch (e) {
      console.error("[telegram] not sent:", e instanceof Error ? e.message : e);
      // it may have arrived although the answer was late: do not send it twice
      if (e instanceof Error && e.name === "TimeoutError") return;
    }
    if (attempt === 1) await new Promise((done) => setTimeout(done, 500));
  }
}
const send = (html: string) => Promise.all(chats().map((c) => sendTo(c, html)));

type PlacedLine = { productId: string; quantity: number; price: number };

/** Call AFTER the order is saved. `lines` = what was ordered just now. */
export async function alertNewOrder(p: { orderId: string; lines: PlacedLine[]; byAdmin?: boolean; merged?: boolean }) {
  if (!telegramOn()) return;
  await Promise.all([sendOrder(p), alertSurge(p.orderId, p.lines)]).catch((e) => console.error("[telegram] order alert failed", p.orderId, e));
}

/** Only the "abnormally much" check. `lines` = boxes added just now (a customer raised a pending order). */
export async function alertSurge(orderId: string, lines: { productId: string; quantity: number }[]) {
  if (!telegramOn() || !lines.length) return;
  try {
    const order = await prisma.order.findUnique({
      where: { id: orderId },
      select: { userId: true, invoiceNo: true, customerName: true, customerShopName: true, customerPhone: true },
    });
    if (!order) return;
    const surges = await findSurges(order.userId, order.invoiceNo, lines);
    if (surges.length) await send(surgeText(surges, order));
  } catch (e) {
    console.error("[telegram] surge check failed", orderId, e);
  }
}

async function sendOrder({ orderId, lines, byAdmin, merged }: Parameters<typeof alertNewOrder>[0]) {
  const order = await prisma.order.findUnique({
    where: { id: orderId },
    select: {
      invoiceNo: true,
      customerName: true,
      customerShopName: true,
      customerPhone: true,
      customerAddress: true,
      totalAmount: true,
      deliveryCode: { select: { code: true } },
    },
  });
  if (!order) return;
  const products = await prisma.product.findMany({ where: { id: { in: lines.map((l) => l.productId) } }, select: { id: true, name: true } });
  const names = new Map(products.map((p) => [p.id, p.name]));
  const boxes = lines.reduce((n, l) => n + l.quantity, 0);
  // joined to an earlier invoice: its total holds older items too, so show what was ordered now
  const amount = merged ? lines.reduce((n, l) => n + Math.round(l.price * 100) * l.quantity, 0) / 100 : order.totalAmount;
  await send(
    [
      `🛒 <b>নতুন অর্ডার</b> #${esc(order.invoiceNo)}`,
      "",
      `<b>${name(order.customerShopName || order.customerName)}</b>`,
      ...(order.customerShopName ? [name(order.customerName)] : []),
      `📞 ${name(order.customerPhone, 30)}`,
      `📍 ${name(order.customerAddress, 200)}${order.deliveryCode ? ` (কোড ${name(order.deliveryCode.code, 30)})` : ""}`,
      "",
      `💰 <b>৳${num(amount)}</b> · ${lines.length} আইটেম · ${num(boxes)} বক্স`,
      ...lines.slice(0, MAX_LINES).map((l) => `• ${name(names.get(l.productId) ?? "?")} × ${num(l.quantity)}`),
      ...(lines.length > MAX_LINES ? [`… আরও ${lines.length - MAX_LINES}টা আইটেম`] : []),
      ...(byAdmin ? ["", "এডমিন প্যানেল থেকে দেওয়া অর্ডার"] : []),
      ...(merged ? ["দোকানের আগের অর্ডারের সাথে এক ইনভয়েসে যোগ হয়েছে"] : []),
    ].join("\n"),
  );
}

function surgeText(surges: Surge[], order: { customerName: string; customerShopName: string | null; customerPhone: string }) {
  const shop = `${name(order.customerShopName || order.customerName)} (${name(order.customerPhone, 30)})`;
  const shown = surges.slice(0, 12);
  return [
    "🚨 <b>অস্বাভাবিক বেশি অর্ডার</b>",
    ...shown.map((s) =>
      s.kind === "SHOP"
        ? `\n<b>${name(s.product)}</b>\n${shop} আজ ${num(s.today)} বক্স অর্ডার করেছে।\n` +
          (s.usual === null ? "এই প্রোডাক্টের আগের হিসাব এখনো কম।" : `সাধারণত একটা দোকান দিনে সর্বোচ্চ ${num(s.usual)} বক্সের মতো নেয়।`)
        : `\n<b>${name(s.product)}</b>\nআজ ${num(s.shops)}টা দোকান মিলে ${num(s.today)} বক্স অর্ডার করেছে।\n` +
          (s.usual === null ? "এই প্রোডাক্টের আগের হিসাব এখনো কম।" : `সাধারণত দিনে গড়ে ${num(s.usual)} বক্স অর্ডার হয়।`),
    ),
    ...(surges.length > shown.length ? [`\n… আরও ${surges.length - shown.length}টা`] : []),
  ].join("\n");
}
