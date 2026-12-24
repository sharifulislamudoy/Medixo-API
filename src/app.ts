// The Nest app, built once. Used by src/main.ts (long-running server: local dev, VPS) and by
// api/index.js (Vercel serverless function). Nothing here opens sockets or starts timers.
import {SupplierAccounts} from "./procurement/supplier-accounts";
import {BoardController} from "./procurement/board.controller";
import {BuyingController} from "./procurement/buying.controller";
import {SupplierInvoicesController} from "./procurement/invoices.controller";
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
import {AdminOrdersController} from "./orders-admin/admin-orders.controller";
import {SessionsReportController} from "./reports/sessions.controller";
import {PnlReportController} from "./reports/pnl.controller";
import {LocationsController} from "./locations/locations.controller";
import {RealtimeController} from "./realtime.controller";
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
import type { INestApplication } from "@nestjs/common";
@Controller("health")
class HealthController { @Get() async health() { await prisma.$queryRaw`SELECT 1`; return {ok:true}; } }
@Module({controllers:[SupplierAccounts,BoardController,BuyingController,SupplierInvoicesController,PricingController,CatalogController,RiderController,CustomersController,NotificationsController,DuesController,ReorderController,InsightsController,InvoicesController,SessionsReportController,PnlReportController,LocationsController,RealtimeController,CheckoutController,AdminOrdersController,ImagesController,HealthController, MediaController, AuthController, ...extraControllers, ...viewControllers, ...routeControllers]})
export class AppModule {}

export async function createApp(): Promise<INestApplication> {
  // No server time zone needed: every Dhaka day/month is worked out in src/lib/dhaka-time.ts
  // (Vercel does not allow setting TZ, and runs in UTC).
  const app = await NestFactory.create(AppModule, { logger: ["error", "warn", "log"] });
  app.setGlobalPrefix("api");
  return app;
}
