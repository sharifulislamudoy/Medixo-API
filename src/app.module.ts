// The Nest root module, used by src/main.ts. Do not name this file app.ts, index.ts or server.ts:
// Vercel treats those names as possible entry points. Nothing here opens sockets or starts timers.
import {SupplierAccounts} from "./procurement/supplier-accounts";
import {BoardController} from "./procurement/board.controller";
import {BuyingController} from "./procurement/buying.controller";
import {SupplierInvoicesController} from "./procurement/invoices.controller";
import {PricingController} from "./pricing/pricing.controller";
import {CatalogController} from "./pricing/catalog.controller";
import {RiderController} from "./delivery/rider.controller";
import {SharingController} from "./delivery/sharing.controller";
import {CustomersController} from "./customers/customers.controller";
import {NotificationsController} from "./notifications/notifications.controller";
import {NoticesController} from "./notices/notices.controller";
import {DuesController} from "./dues/dues.controller";
import {ReorderController} from "./reorder/reorder.controller";
import {InsightsController} from "./insights/insights.controller";
import {InvoicesController} from "./invoices/invoices.controller";
import {PackingController} from "./packing/packing.controller";
import {CheckoutController} from "./checkout/checkout.controller";
import {AdminOrdersController} from "./orders-admin/admin-orders.controller";
import {SessionsReportController} from "./reports/sessions.controller";
import {PnlReportController} from "./reports/pnl.controller";
import {VisitsReportController} from "./reports/visits.controller";
import {MarketersController} from "./marketers/marketers.controller";
import {LocationsController} from "./locations/locations.controller";
import {RealtimeController} from "./realtime.controller";
import {ImagesController} from "./images/images.controller";
import {HomeController} from "./home/home.controller";
import {PublicCatalogController} from "./public/public-catalog.controller";
import "reflect-metadata";
import "dotenv/config";
import { Module, Controller, Get } from "@nestjs/common";
import { routeControllers } from "./routes";
import { AuthController } from "./auth.controller";
import { extraControllers } from "./management";
import { viewControllers } from "./views";
import { prisma } from "./lib/prisma";
import { MediaController } from "./media.controller";
@Controller("health")
class HealthController { @Get() async health() { await prisma.$queryRaw`SELECT 1`; return {ok:true}; } }
@Module({controllers:[PublicCatalogController,SupplierAccounts,BoardController,BuyingController,SupplierInvoicesController,PricingController,CatalogController,RiderController,SharingController,CustomersController,NotificationsController,NoticesController,DuesController,ReorderController,InsightsController,InvoicesController,PackingController,SessionsReportController,PnlReportController,VisitsReportController,LocationsController,MarketersController,RealtimeController,CheckoutController,AdminOrdersController,ImagesController,HomeController,HealthController, MediaController, AuthController, ...extraControllers, ...viewControllers, ...routeControllers]})
export class AppModule {}
