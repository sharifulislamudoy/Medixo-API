// src/lib/image-health.ts
// Finds product photos that are missing, only a stand-in (placeholder), or whose link no longer loads.
import type { ImageStatus } from "@prisma/client";
import { prisma } from "./prisma";

const TIMEOUT_MS = 8000;
/** A product is checked again after this long */
export const RECHECK_AFTER_MS = 24 * 3600 * 1000;

/** Without loading anything: empty, or a stand-in such as "/Logo.png" */
export function classify(url: string | null | undefined): ImageStatus | null {
  const u = (url ?? "").trim();
  if (!u) return "MISSING";
  // Paths on our own site (like /Logo.png) are app files, not product photos
  if (u.startsWith("/") || /placeholder|no[-_ ]?image|default[-_ ]?product/i.test(u)) return "PLACEHOLDER";
  if (!/^https?:\/\//i.test(u)) return "BROKEN";
  return null; // a real link: has to be loaded to know
}

/** Loads the link (HEAD, then a 1-byte GET if HEAD is not allowed). OK only for a real image. */
export async function checkUrl(url: string): Promise<{ status: ImageStatus; error: string | null }> {
  const quick = classify(url);
  if (quick) return { status: quick, error: quick === "BROKEN" ? "Not a web link" : null };
  const attempt = async (method: "HEAD" | "GET") => {
    const ctrl = new AbortController();
    const t = setTimeout(() => ctrl.abort(), TIMEOUT_MS);
    try {
      return await fetch(url, {
        method,
        redirect: "follow",
        signal: ctrl.signal,
        headers: method === "GET" ? { Range: "bytes=0-0" } : undefined,
      });
    } finally {
      clearTimeout(t);
    }
  };
  try {
    let res = await attempt("HEAD");
    if (res.status === 405 || res.status === 403 || res.status === 501) res = await attempt("GET");
    if (!res.ok) return { status: "BROKEN", error: `Link answers ${res.status}` };
    const type = res.headers.get("content-type") ?? "";
    if (!type.startsWith("image/")) return { status: "BROKEN", error: `Not an image (${type || "unknown type"})` };
    return { status: "OK", error: null };
  } catch (e) {
    const err = e as Error;
    return { status: "BROKEN", error: err.name === "AbortError" ? "Link did not answer in 8 seconds" : `Cannot load: ${err.message}` };
  }
}

/** Checks the given products and saves the result. */
export async function checkProducts(products: { id: string; image: string }[], concurrency = 8) {
  const queue = [...products];
  const counts: Partial<Record<ImageStatus, number>> = {};
  await Promise.all(
    Array.from({ length: Math.min(concurrency, queue.length) }, async () => {
      for (let p = queue.shift(); p; p = queue.shift()) {
        const r = await checkUrl(p.image);
        counts[r.status] = (counts[r.status] ?? 0) + 1;
        await prisma.product.update({
          where: { id: p.id },
          data: { imageStatus: r.status, imageError: r.error, imageCheckedAt: new Date() },
        });
      }
    }),
  );
  return counts;
}

/** Fields to save when a product's image is set or changed (the link itself is checked on the next run). */
export function imageFieldsFor(url: string) {
  const quick = classify(url);
  return quick
    ? { imageStatus: quick, imageError: null, imageCheckedAt: new Date() }
    : { imageStatus: "UNCHECKED" as const, imageError: null, imageCheckedAt: null };
}
