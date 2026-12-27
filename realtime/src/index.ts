// Medixo realtime worker (Cloudflare Workers + Durable Objects).
//
// Why: the main API runs serverless on Vercel, which cannot keep connections open. This worker
// keeps the WebSockets open instead (one room per channel), and the API only tells it "something
// changed". It also calls the API's daily job once a day (Vercel Hobby crons are too limited).
//
//   GET  /connect?ticket=…   browser opens a WebSocket (ticket comes from the API, valid 60 s)
//   POST /publish            API → { channel, event, data }   (Authorization: Bearer REALTIME_SECRET)
//   GET  /health             "ok"
//   cron (wrangler.jsonc)    → GET {BACKEND_URL}/api/cron/daily (Authorization: Bearer CRON_SECRET)
//
// Messages to the browser: {"event":"…","data":…}. The browser answers "ping" → "pong" for keep-alive
// (handled by Cloudflare without waking the room, so idle rooms cost nothing).
import { DurableObject } from "cloudflare:workers";

export interface Env {
  HUB: DurableObjectNamespace<Hub>;
  REALTIME_SECRET: string;
  CRON_SECRET: string;
  BACKEND_URL: string;
  /** optional: comma-separated site origins allowed to open sockets, e.g. https://admin.medixo.com.bd */
  ALLOWED_ORIGINS?: string;
}

const CHANNEL = /^(admin|suppliers|customers|user:[A-Za-z0-9_-]{1,64})$/;
const enc = new TextEncoder();

function b64url(bytes: ArrayBuffer) {
  let s = "";
  for (const b of new Uint8Array(bytes)) s += String.fromCharCode(b);
  return btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}
function fromB64url(s: string) {
  const pad = s.replace(/-/g, "+").replace(/_/g, "/") + "===".slice((s.length + 3) % 4);
  return atob(pad);
}
/** Same check as the API's issueTicket(): body.signature, HMAC-SHA256 with REALTIME_SECRET. */
async function verifyTicket(ticket: string | null, secret: string) {
  if (!ticket || !secret || secret.length < 32) return null;
  const [body, sig] = ticket.split(".");
  if (!body || !sig) return null;
  const key = await crypto.subtle.importKey("raw", enc.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const expected = b64url(await crypto.subtle.sign("HMAC", key, enc.encode(body)));
  if (expected.length !== sig.length) return null;
  let diff = 0;
  for (let i = 0; i < sig.length; i++) diff |= expected.charCodeAt(i) ^ sig.charCodeAt(i);
  if (diff) return null;
  try {
    const t = JSON.parse(fromB64url(body)) as { c?: string; e?: number };
    if (typeof t.c !== "string" || !CHANNEL.test(t.c) || typeof t.e !== "number" || t.e < Date.now()) return null;
    return { channel: t.c, sig, exp: t.e };
  } catch {
    return null;
  }
}
function sameSecret(a: string, b: string) {
  if (!a || !b || a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}
const hub = (env: Env, channel: string) => env.HUB.get(env.HUB.idFromName(channel));

export default {
  async fetch(req: Request, env: Env): Promise<Response> {
    const url = new URL(req.url);

    if (url.pathname === "/connect") {
      if (req.headers.get("Upgrade")?.toLowerCase() !== "websocket") return new Response("Expected a WebSocket", { status: 426 });
      const allowed = (env.ALLOWED_ORIGINS || "").split(",").map((s) => s.trim()).filter(Boolean);
      const origin = req.headers.get("Origin");
      if (allowed.length && origin && !allowed.includes(origin)) return new Response("Origin not allowed", { status: 403 });
      const t = await verifyTicket(url.searchParams.get("ticket"), env.REALTIME_SECRET);
      if (!t) return new Response("Invalid or expired ticket", { status: 401 });
      const inner = new Request("https://hub/connect", req);
      inner.headers.set("x-ticket", t.sig);
      inner.headers.set("x-ticket-exp", String(t.exp));
      return hub(env, t.channel).fetch(inner);
    }

    if (url.pathname === "/publish" && req.method === "POST") {
      const auth = (req.headers.get("Authorization") || "").replace(/^Bearer /, "");
      if (!sameSecret(auth, env.REALTIME_SECRET || "")) return new Response("Unauthorized", { status: 401 });
      let msg: { channel?: string; event?: string; data?: unknown };
      try {
        msg = await req.json();
      } catch {
        return new Response("Bad JSON", { status: 400 });
      }
      if (typeof msg.channel !== "string" || !CHANNEL.test(msg.channel) || typeof msg.event !== "string" || !msg.event)
        return new Response("Bad message", { status: 400 });
      const text = JSON.stringify({ event: msg.event, data: msg.data ?? null });
      if (text.length > 64_000) return new Response("Too large", { status: 413 });
      const sent = await hub(env, msg.channel).broadcast(text);
      return Response.json({ ok: true, sent });
    }

    if (url.pathname === "/health") return new Response("ok");
    return new Response("Not found", { status: 404 });
  },

  /** Daily job (see "triggers" in wrangler.jsonc): reorder reminders, payment labels, expired lists. */
  async scheduled(_controller: ScheduledController, env: Env, ctx: ExecutionContext) {
    ctx.waitUntil(
      (async () => {
        const r = await fetch(env.BACKEND_URL.replace(/\/+$/, "") + "/api/cron/daily", {
          headers: { Authorization: "Bearer " + env.CRON_SECRET },
        });
        const body = await r.text();
        console.log("daily job:", r.status, body.slice(0, 300));
        if (!r.ok) throw new Error("daily job failed: " + r.status);
      })(),
    );
  },
} satisfies ExportedHandler<Env>;

/** One room per channel. Sockets use the Hibernation API: a quiet room is not billed for time. */
export class Hub extends DurableObject<Env> {
  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    // keep-alive answered by Cloudflare itself, without waking this object
    this.ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair("ping", "pong"));
  }

  async fetch(req: Request): Promise<Response> {
    // a ticket works once: a copied link cannot be used again
    const sig = req.headers.get("x-ticket") || "";
    const exp = Number(req.headers.get("x-ticket-exp"));
    if (!sig || !Number.isFinite(exp)) return new Response("Bad ticket", { status: 401 });
    if (await this.ctx.storage.get("t:" + sig)) return new Response("Ticket already used", { status: 401 });
    await this.ctx.storage.put("t:" + sig, exp);
    // forget used tickets once they have expired anyway
    const now = Date.now();
    const old = [...(await this.ctx.storage.list<number>({ prefix: "t:", limit: 100 })).entries()].filter(([, e]) => e < now).map(([k]) => k);
    if (old.length) await this.ctx.storage.delete(old);

    const pair = new WebSocketPair();
    const [client, server] = Object.values(pair);
    this.ctx.acceptWebSocket(server);
    return new Response(null, { status: 101, webSocket: client });
  }

  /** Send to every open socket in this room. Returns how many got it. */
  async broadcast(text: string) {
    let sent = 0;
    for (const ws of this.ctx.getWebSockets()) {
      try {
        ws.send(text);
        sent++;
      } catch {
        /* socket already closing */
      }
    }
    return sent;
  }

  async webSocketMessage(_ws: WebSocket, _message: string | ArrayBuffer) {
    // browsers only listen; anything else is ignored
  }

  async webSocketClose(ws: WebSocket, code: number, reason: string) {
    try {
      ws.close(code, reason);
    } catch {
      /* already closed */
    }
  }
}
