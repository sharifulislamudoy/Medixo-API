// Offers and notices for customers: in the bell of the customer site, and on phones that allowed it.
// Call notifyCustomers() when something is published for the first time. Each thing is sent once:
// hiding it and showing it again puts it back in the bell but does not send it again.
import { Prisma, type CustomerMessageKind } from "@prisma/client";
import { prisma } from "./prisma";
import { sendPush } from "./push";
import { publish, emitToUser } from "./realtime";

export type CustomerMessageInput = {
  kind: CustomerMessageKind;
  /** id of the banner / promotion / offer / notice */
  sourceId: string;
  /** only this customer; leave out for every customer */
  userId?: string;
  title: string;
  body: string;
  /** page to open: a path on the customer site or a full https address */
  link?: string | null;
  imageUrl?: string | null;
};

const PUSH_BODY_MAX = 180;
const short = (s: string) => {
  const one = s.replace(/\s+/g, " ").trim();
  return one.length > PUSH_BODY_MAX ? one.slice(0, PUSH_BODY_MAX - 1).trimEnd() + "…" : one;
};
/** "/path" on our site or http(s); anything else opens the home page */
function safeLink(link: string | null | undefined) {
  const l = link?.trim();
  if (!l) return "/";
  if (/^\/(?![/\\])/.test(l)) return l;
  return /^https?:\/\//i.test(l) ? l : "/";
}

/**
 * Call AFTER the thing is saved. Never throws: a failed message must not fail publishing.
 * Returns how many phones got it, or null when it was sent before (or could not be sent).
 */
export async function notifyCustomers(m: CustomerMessageInput): Promise<number | null> {
  try {
    const text = { title: m.title.trim(), body: m.body.trim(), link: safeLink(m.link), imageUrl: m.imageUrl || null };
    let row;
    try {
      row = await prisma.customerMessage.create({ data: { kind: m.kind, sourceId: m.sourceId, userId: m.userId ?? null, ...text } });
    } catch (e) {
      if (!(e instanceof Prisma.PrismaClientKnownRequestError && e.code === "P2002")) throw e;
      // published before: back in the bell with the current text, without a new notification
      await prisma.customerMessage.update({ where: { kind_sourceId: { kind: m.kind, sourceId: m.sourceId } }, data: { ...text, active: true } });
      return null;
    }
    // open tabs reload their bell; phones get a push
    const [phones] = await Promise.all([
      sendPush(row.userId, { id: row.id, title: row.title, body: short(row.body), link: row.link, imageUrl: row.imageUrl }),
      row.userId ? emitToUser(row.userId, "message", {}) : publish("customers", "message"),
    ]);
    return phones;
  } catch (e) {
    console.error("notifyCustomers failed", m.kind, m.sourceId, e);
    return null;
  }
}

/** A published thing was edited: correct its text and link in the bell, without a new notification. Never throws. */
export async function correctMessage(m: CustomerMessageInput) {
  try {
    await prisma.customerMessage.updateMany({
      where: { kind: m.kind, sourceId: m.sourceId },
      data: { title: m.title.trim(), body: m.body.trim(), link: safeLink(m.link), imageUrl: m.imageUrl || null },
    });
  } catch (e) {
    console.error("correctMessage failed", m.kind, m.sourceId, e);
  }
}

/** The source was hidden, cancelled or deleted: take the message out of the bell. Never throws. */
export async function withdrawMessage(kind: CustomerMessageKind, sourceId: string) {
  try {
    await prisma.customerMessage.updateMany({ where: { kind, sourceId, active: true }, data: { active: false } });
  } catch (e) {
    console.error("withdrawMessage failed", kind, sourceId, e);
  }
}

/** Messages this customer can see: for everyone or only them, sent since they joined */
async function visibleTo(userId: string): Promise<Prisma.CustomerMessageWhereInput> {
  const u = await prisma.user.findUniqueOrThrow({ where: { id: userId }, select: { createdAt: true } });
  return { active: true, createdAt: { gte: u.createdAt }, OR: [{ userId: null }, { userId }] };
}

export async function listMessages(userId: string, take: number) {
  const where = await visibleTo(userId);
  const seen = await prisma.customerMessageSeen.findUnique({ where: { userId } });
  const [rows, unread] = await Promise.all([
    prisma.customerMessage.findMany({ where, orderBy: { createdAt: "desc" }, take }),
    prisma.customerMessage.count({ where: { AND: [where, seen ? { createdAt: { gt: seen.seenAt } } : {}] } }),
  ]);
  return { unread, rows: rows.map((r) => ({ ...r, read: !!seen && r.createdAt <= seen.seenAt })) };
}

export async function markMessagesSeen(userId: string) {
  const seenAt = new Date();
  await prisma.customerMessageSeen.upsert({ where: { userId }, create: { userId, seenAt }, update: { seenAt } });
}
