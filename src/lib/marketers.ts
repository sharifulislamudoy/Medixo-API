// src/lib/marketers.ts — marketing people and the shops they brought in.
// The tables come with migration 202612270020_marketers, which is run by hand after a deploy. Until then
// invoices and sign-up work as before, just without marketers.
import { prisma } from "./prisma";

export type MarketerContact = { name: string; phone: string };
export class MarketerError extends Error {}

const tableMissing = (e: unknown) => (e as { code?: string })?.code === "P2021";
export async function orIfMissing<T>(query: Promise<T>, fallback: T): Promise<T> {
  try {
    return await query;
  } catch (e) {
    if (tableMissing(e)) return fallback;
    throw e;
  }
}

/** Marketer of each of these shops (shops without one are left out) */
export async function marketersOf(userIds: string[]): Promise<Map<string, MarketerContact>> {
  const rows = await orIfMissing(
    prisma.customerMarketer.findMany({
      where: { userId: { in: [...new Set(userIds)] } },
      select: { userId: true, marketer: { select: { name: true, phone: true } } },
    }),
    [],
  );
  return new Map(rows.map((r) => [r.userId, r.marketer]));
}

/** The marketer chosen at sign-up: an id that can be used, or null when none was chosen */
export async function checkMarketer(id: unknown): Promise<string | null> {
  if (id == null || id === "") return null;
  const found = typeof id === "string" ? await orIfMissing(prisma.marketer.findFirst({ where: { id, active: true }, select: { id: true } }), null) : null;
  if (!found) throw new MarketerError("This marketing person is no longer available. Choose again.");
  return found.id;
}
