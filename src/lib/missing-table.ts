import { Prisma } from "@prisma/client";

/**
 * Migrations are run by hand, so a deploy can be live before its new table exists.
 * Reads go through here so the page still opens (with `fallback`) until then.
 */
export async function ifTableExists<T>(read: () => Promise<T>, fallback: T): Promise<T> {
  try {
    return await read();
  } catch (e) {
    if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === "P2021") return fallback;
    throw e;
  }
}
