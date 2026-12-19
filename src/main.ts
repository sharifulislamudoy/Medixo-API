import {SupplierAccounts} from "./procurement/supplier-accounts";
import {BoardController} from "./procurement/board.controller";
import {PricingController} from "./pricing/pricing.controller";
import {CatalogController} from "./pricing/catalog.controller";
import {RiderController} from "./delivery/rider.controller";
import {CustomersController} from "./customers/customers.controller";
import {NotificationsController} from "./notifications/notifications.controller";
import {DuesController} from "./dues/dues.controller";
import {ReorderController} from "./reorder/reorder.controller";
import {InsightsController} from "./insights/insights.controller";
import {InvoicesController} from "./invoices/invoices.controller";
import {CheckoutController} from "./checkout/checkout.controller";
import {SessionsReportController} from "./reports/sessions.controller";
import {startReorderReminders} from "./lib/reorder";
import {startRealtime} from "./lib/realtime";
import {resyncAllPaymentStatus} from "./lib/payments";
import {ImagesController} from "./images/images.controller";
import "reflect-metadata";
import "dotenv/config";
import { Module, Controller, Get } from "@nestjs/common";
import { NestFactory } from "@nestjs/core";
import { routeControllers } from "./routes";
import { AuthController } from "./auth.controller";
import { extraControllers } from "./management";
import { viewControllers } from "./views";
import { prisma } from "./lib/prisma";
import { MediaController } from "./media.controller";
@Controller("health")
class HealthController { @Get() async health() { await prisma.$queryRaw`SELECT 1`; return {ok:true}; } }
@Module({controllers:[SupplierAccounts,BoardController,PricingController,CatalogController,RiderController,CustomersController,NotificationsController,DuesController,ReorderController,InsightsController,InvoicesController,SessionsReportController,CheckoutController,ImagesController,HealthController, MediaController, AuthController, ...extraControllers, ...viewControllers, ...routeControllers]})
class AppModule {}
async function bootstrap() {
  // No server time zone needed: every Dhaka day/month is worked out in src/lib/dhaka-time.ts
  // (Vercel does not allow setting TZ, and runs in UTC).
  await prisma.$connect();
  const app = await NestFactory.create(AppModule);
  app.enableShutdownHooks();
  app.setGlobalPrefix("api");
  startRealtime(app.getHttpServer());
  await app.listen(Number(process.env.PORT || 4000));
  // Paid / due labels follow the payments; re-check them once in the background (writes only what changed)
  resyncAllPaymentStatus(prisma).catch((e) => console.error("payment label check failed", e));
  // "Time to reorder" bell messages, once a day
  if (process.env.REORDER_REMINDERS !== "off") startReorderReminders();
}
bootstrap().catch(error => { console.error(error); process.exit(1); });
