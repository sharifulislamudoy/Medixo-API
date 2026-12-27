// Live updates through the Cloudflare realtime worker (realtime/ folder), so the API itself can run
// serverless on Vercel (no open sockets, no timers here).
//
//   Browser ── asks the API (signed in) for a ticket ──▶ { ticket, url }
//   Browser ── opens  wss://<worker>/connect?ticket=… ──▶ Cloudflare (one room per channel)
//   API     ── after a change: POST <worker>/publish ──▶ Cloudflare ──▶ every open tab in that room
//
// Channels: "user:<id>" (a shop's bell), "customers" (offers and notices for every shop), "admin" (live map, Buying page), "suppliers" (/supplier).
// The browser only gets a "something changed" message; it then reloads from the API as before, so
// the API stays the only source of numbers. If the worker is not set up (REALTIME_URL empty) or
// down, nothing breaks: every page also re-checks on a timer.
//
// Env (backend): REALTIME_URL  = https://medixo-realtime.<you>.workers.dev
//                REALTIME_SECRET = same long random text as the worker's REALTIME_SECRET
import { createHmac } from "node:crypto";

const TICKET_MS = 60_000;

function secret() {
  const s = process.env.REALTIME_SECRET;
  return s && s.length >= 32 ? s : null;
}
const baseUrl = () => (process.env.REALTIME_URL || "").replace(/\/+$/, "");
export const realtimeOn = () => !!(baseUrl() && secret());

const b64 = (s: string) => Buffer.from(s).toString("base64url");
const sign = (body: string, key: string) => createHmac("sha256", key).update(body).digest("base64url");

/**
 * One-time-ish ticket (valid 60 s) to join one channel. Signed, so the worker can check it
 * without asking the API, and nothing has to be remembered here (works on serverless).
 * Returns null when live updates are not configured.
 */
export function issueTicket(channel: string) {
  const key = secret();
  const url = baseUrl();
  if (!key || !url) return null;
  const body = b64(JSON.stringify({ c: channel, e: Date.now() + TICKET_MS }));
  // browsers connect with wss:// to the same host
  return { ticket: `${body}.${sign(body, key)}`, url: url.replace(/^http/, "ws") + "/connect" };
}

/** Tell every open tab in a channel that something changed. Never throws; waits at most 2.5 s. */
export async function publish(channel: string, event: string, data: unknown = {}) {
  const key = secret();
  const url = baseUrl();
  if (!key || !url) return false;
  try {
    const r = await fetch(url + "/publish", {
      method: "POST",
      headers: { "content-type": "application/json", authorization: "Bearer " + key },
      body: JSON.stringify({ channel, event, data }),
      signal: AbortSignal.timeout(2500),
    });
    return r.ok;
  } catch (e) {
    console.error("[realtime] publish failed:", channel, event, e instanceof Error ? e.message : e);
    return false;
  }
}

/** Send to every open tab of this shop (bell). */
export function emitToUser(userId: string, event: string, payload: unknown) {
  return publish(`user:${userId}`, event, payload);
}

/** Buying list changed: admin Buying page and every supplier page reload. */
export function buyingChanged(reason: string) {
  return Promise.all([publish("admin", "buying", { reason }), publish("suppliers", "buying", { reason })]);
}
