// Live messages to signed-in customers (socket.io on the same port as the API).
//
// Sign-in for the socket: the browser never sees the session token (it is an httpOnly cookie on
// the customer site). So the customer site asks POST /api/notifications/socket-ticket (with the
// cookie, through its own proxy) and gets a one-time ticket that works for 60 seconds. The
// browser connects with that ticket and joins its own room "user:<id>".
//
// If the socket cannot connect (blocked network, wrong URL), nothing breaks: the bell also
// re-checks on a timer and when the tab comes back.
import { randomBytes } from "node:crypto";
import type { Server as HttpServer } from "node:http";
import { Server } from "socket.io";

const TICKET_MS = 60_000;
const tickets = new Map<string, { userId: string; expires: number }>();
let io: Server | null = null;

export function issueTicket(userId: string) {
  const now = Date.now();
  for (const [k, t] of tickets) if (t.expires <= now) tickets.delete(k);
  const ticket = randomBytes(24).toString("base64url");
  tickets.set(ticket, { userId, expires: now + TICKET_MS });
  return ticket;
}

function useTicket(ticket: unknown) {
  if (typeof ticket !== "string") return null;
  const t = tickets.get(ticket);
  tickets.delete(ticket);
  return t && t.expires > Date.now() ? t.userId : null;
}

export function startRealtime(server: HttpServer) {
  io = new Server(server, {
    path: "/socket.io",
    // Sign-in is the ticket, not a cookie, so any site origin may connect
    cors: { origin: true, credentials: false },
  });
  io.use((socket, next) => {
    const userId = useTicket(socket.handshake.auth?.ticket);
    if (!userId) return next(new Error("unauthorized"));
    socket.data.userId = userId;
    next();
  });
  io.on("connection", (socket) => {
    socket.join(`user:${socket.data.userId}`);
  });
  return io;
}

/** Send to every open tab of this user. Does nothing if the socket server is not running (scripts, tests). */
export function emitToUser(userId: string, event: string, payload: unknown) {
  io?.to(`user:${userId}`).emit(event, payload);
}
