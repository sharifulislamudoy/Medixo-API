// Long-running server (local development, or a VPS). On Vercel, api/index.js is used instead.
import "reflect-metadata";
import "dotenv/config";
import { createApp } from "./app";
import { prisma } from "./lib/prisma";
import { startReorderReminders } from "./lib/reorder";
import { resyncAllPaymentStatus } from "./lib/payments";

async function bootstrap() {
  await prisma.$connect();
  const app = await createApp();
  app.enableShutdownHooks();
  await app.listen(Number(process.env.PORT || 4000));
  // On Vercel these two run from the daily job (GET /api/cron/daily, called by the Cloudflare worker).
  // Paid / due labels follow the payments; re-check them once in the background (writes only what changed)
  resyncAllPaymentStatus(prisma).catch((e) => console.error("payment label check failed", e));
  // "Time to reorder" bell messages, once a day
  if (process.env.REORDER_REMINDERS !== "off") startReorderReminders();
}
bootstrap().catch((error) => {
  console.error(error);
  process.exit(1);
});
