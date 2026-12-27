// Entry point everywhere: local development, a VPS, and Vercel.
// Vercel detects NestJS by itself, runs this file and takes over the server that app.listen() starts
// (no vercel.json or api/ folder needed). Vercel only accepts this file as the entry point if it
// imports "@nestjs/core" itself, so keep NestFactory.create() here.
// On Vercel nothing may run in the background, so the two background jobs below are skipped there: the Cloudflare worker calls GET /api/cron/daily
// once a day instead (see DEPLOY-VERCEL-CLOUDFLARE.md).
import "reflect-metadata";
import "dotenv/config";
import { NestFactory } from "@nestjs/core";
import { AppModule } from "./app.module";
import { prisma } from "./lib/prisma";
import { startReorderReminders } from "./lib/reorder";
import { resyncAllPaymentStatus } from "./lib/payments";

const onVercel = !!process.env.VERCEL; // Vercel sets VERCEL=1 at build and run time

async function bootstrap() {
  // No server time zone needed: every Dhaka day/month is worked out in src/lib/dhaka-time.ts
  // (Vercel does not allow setting TZ, and runs in UTC).
  const app = await NestFactory.create(AppModule, { logger: ["error", "warn", "log"] });
  app.setGlobalPrefix("api");
  if (!onVercel) app.enableShutdownHooks();
  await app.listen(Number(process.env.PORT || 4000));
  if (onVercel) return;
  await prisma.$connect();
  // Paid / due labels follow the payments; re-check them once in the background (writes only what changed)
  resyncAllPaymentStatus(prisma).catch((e) => console.error("payment label check failed", e));
  // "Time to reorder" bell messages, once a day
  if (process.env.REORDER_REMINDERS !== "off") startReorderReminders();
}
bootstrap().catch((error) => {
  console.error(error);
  process.exit(1);
});
