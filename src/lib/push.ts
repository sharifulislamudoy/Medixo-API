// Web Push: messages on the customer's phone, also when the site is closed.
//
//   Customer site ── asks GET push/key, the phone allows it ──▶ POST push/subscribe (one row per phone)
//   sendPush()    ── encrypted message ──▶ Google / Apple / Mozilla / Microsoft ──▶ the phone's sw.js shows it
//
// The key pair is made once and kept in the database, so nothing has to be set up on Vercel.
// (VAPID_PUBLIC_KEY + VAPID_PRIVATE_KEY in the environment are used instead when both are set.)
import webpush, { WebPushError } from "web-push";
import { Prisma } from "@prisma/client";
import { prisma } from "./prisma";

/** What the push services may ask us to contact about this sender */
const SUBJECT = process.env.VAPID_SUBJECT || "mailto:office.medixo@gmail.com";
const AT_ONCE = 50;
const TIMEOUT_MS = 5000;
/** phones that are off get the message when they are back, up to 2 days later */
const KEEP_SECONDS = 2 * 24 * 3600;
const PHONES_PER_CUSTOMER = 5;

export type PushPayload = { id: string; title: string; body: string; link: string; imageUrl: string | null };

type Keys = { publicKey: string; privateKey: string };
let keys: Promise<Keys> | null = null;

async function loadKeys(): Promise<Keys> {
  const { VAPID_PUBLIC_KEY, VAPID_PRIVATE_KEY } = process.env;
  if (VAPID_PUBLIC_KEY && VAPID_PRIVATE_KEY) return { publicKey: VAPID_PUBLIC_KEY, privateKey: VAPID_PRIVATE_KEY };
  const saved = await prisma.pushKeys.findUnique({ where: { id: "default" } });
  if (saved) return saved;
  // two servers starting together: only one pair is kept, both read that one
  await prisma.pushKeys.createMany({ data: [{ id: "default", ...webpush.generateVAPIDKeys() }], skipDuplicates: true });
  return prisma.pushKeys.findUniqueOrThrow({ where: { id: "default" } });
}
function pushKeys() {
  keys ??= loadKeys().catch((e) => {
    keys = null; // try again next time
    throw e;
  });
  return keys;
}
export const pushPublicKey = async () => (await pushKeys()).publicKey;

// The address comes from the browser and we send requests to it: only the real push services are allowed.
const PUSH_HOSTS = [/^fcm\.googleapis\.com$/, /^([a-z0-9-]+\.)*push\.services\.mozilla\.com$/, /^([a-z0-9-]+\.)*push\.apple\.com$/, /^([a-z0-9-]+\.)*notify\.windows\.com$/];

export type SubscriptionInput = { endpoint: string; p256dh: string; auth: string };

/** Checks a browser's PushSubscription JSON; null when it is not one we can use */
export function readSubscription(b: unknown): SubscriptionInput | null {
  const s = b as { endpoint?: unknown; keys?: { p256dh?: unknown; auth?: unknown } } | null;
  const endpoint = s?.endpoint;
  const p256dh = s?.keys?.p256dh;
  const auth = s?.keys?.auth;
  if (typeof endpoint !== "string" || typeof p256dh !== "string" || typeof auth !== "string") return null;
  if (endpoint.length > 1000 || !/^[\w-]{80,100}=*$/.test(p256dh) || !/^[\w-]{20,30}=*$/.test(auth)) return null;
  try {
    const u = new URL(endpoint);
    if (u.protocol !== "https:" || u.port || !PUSH_HOSTS.some((h) => h.test(u.hostname))) return null;
  } catch {
    return null;
  }
  return { endpoint, p256dh, auth };
}

/** Remember this phone. A phone belongs to whoever signed in on it last. */
export async function saveSubscription(userId: string, s: SubscriptionInput) {
  const data = { userId, p256dh: s.p256dh, auth: s.auth };
  await prisma.pushSubscription.upsert({ where: { endpoint: s.endpoint }, create: { ...data, endpoint: s.endpoint }, update: data });
  const old = await prisma.pushSubscription.findMany({
    where: { userId, endpoint: { not: s.endpoint } },
    orderBy: { createdAt: "desc" },
    skip: PHONES_PER_CUSTOMER - 1,
    select: { id: true },
  });
  if (old.length) await prisma.pushSubscription.deleteMany({ where: { id: { in: old.map((o) => o.id) } } });
}

/** Send to one customer's phones, or to every approved customer (userId null). Returns how many phones got it. */
export async function sendPush(userId: string | null, payload: PushPayload) {
  const where: Prisma.PushSubscriptionWhereInput = { user: { role: "SHOP_OWNER", status: "APPROVED" }, ...(userId ? { userId } : {}) };
  const phones = await prisma.pushSubscription.findMany({ where });
  if (!phones.length) return 0;
  const vapidDetails = { subject: SUBJECT, ...(({ publicKey, privateKey }) => ({ publicKey, privateKey }))(await pushKeys()) };
  const text = JSON.stringify(payload);
  const gone: string[] = [];
  let sent = 0;
  const queue = [...phones];
  const worker = async () => {
    for (let p = queue.pop(); p; p = queue.pop()) {
      try {
        await webpush.sendNotification({ endpoint: p.endpoint, keys: { p256dh: p.p256dh, auth: p.auth } }, text, {
          vapidDetails,
          TTL: KEEP_SECONDS,
          timeout: TIMEOUT_MS,
        });
        sent++;
      } catch (e) {
        // 404 / 410: notifications were turned off or the app was removed on that phone
        if (e instanceof WebPushError && (e.statusCode === 404 || e.statusCode === 410)) gone.push(p.id);
        else console.error("[push] failed:", new URL(p.endpoint).hostname, e instanceof WebPushError ? e.statusCode : e instanceof Error ? e.message : e);
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(AT_ONCE, phones.length) }, worker));
  if (gone.length) await prisma.pushSubscription.deleteMany({ where: { id: { in: gone } } });
  return sent;
}
