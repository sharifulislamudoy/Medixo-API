// Sign-in history: who signed in, when, on what device. One device per account (admins excepted):
// a new sign-in ends the old session, and that old device is told why the next time it asks.
import type { Request } from "express";
import type { LoginEndReason, Prisma } from "@prisma/client";

/** Phone / tablet / computer, system and browser from the user-agent (good enough for reports) */
export function parseDevice(ua: string | null | undefined) {
  const s = ua ?? "";
  const tablet = /iPad|Tablet|PlayBook|Silk|(Android(?!.*Mobile))/i.test(s);
  const mobile = !tablet && /Mobi|iPhone|iPod|Android|BlackBerry|Opera Mini|IEMobile/i.test(s);
  const deviceType = !s ? null : tablet ? "TABLET" : mobile ? "MOBILE" : "DESKTOP";
  const os = /Windows/i.test(s)
    ? "Windows"
    : /iPhone|iPad|iPod/i.test(s)
      ? "iOS"
      : /Android/i.test(s)
        ? "Android"
        : /Mac OS X|Macintosh/i.test(s)
          ? "macOS"
          : /CrOS/i.test(s)
            ? "ChromeOS"
            : /Linux/i.test(s)
              ? "Linux"
              : s
                ? "Other"
                : null;
  const browser = /Edg\//i.test(s)
    ? "Edge"
    : /OPR\/|Opera/i.test(s)
      ? "Opera"
      : /SamsungBrowser/i.test(s)
        ? "Samsung Internet"
        : /Firefox|FxiOS/i.test(s)
          ? "Firefox"
          : /Chrome|CriOS/i.test(s)
            ? "Chrome"
            : /Safari/i.test(s)
              ? "Safari"
              : s
                ? "Other"
                : null;
  return { deviceType, os, browser };
}

/** Where the request came from. The web apps pass on the real visitor's address and browser. */
export function clientOf(req: Request, deviceId: unknown) {
  const h = (k: string) => {
    const v = req.headers[k];
    return (Array.isArray(v) ? v[0] : v)?.toString().slice(0, 400) || null;
  };
  const ip = (h("x-client-ip") ?? h("x-forwarded-for") ?? req.ip ?? "").split(",")[0].trim() || null;
  const userAgent = h("x-client-ua") ?? h("user-agent");
  const id = typeof deviceId === "string" && /^[A-Za-z0-9-]{8,64}$/.test(deviceId) ? deviceId : null;
  return { ip, userAgent, deviceId: id, ...parseDevice(userAgent) };
}

/** Sessions ending: mark their sign-ins with why */
export async function endLogins(tx: Prisma.TransactionClient, tokenDigests: string[], reason: LoginEndReason) {
  if (!tokenDigests.length) return;
  await tx.loginEvent.updateMany({ where: { tokenDigest: { in: tokenDigests }, endedAt: null }, data: { endedAt: new Date(), endReason: reason } });
}
