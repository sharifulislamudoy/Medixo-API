import {SupplierAccounts} from "./procurement/supplier-accounts";
import {BoardController} from "./procurement/board.controller";
import {PricingController} from "./pricing/pricing.controller";
import {CatalogController} from "./pricing/catalog.controller";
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
@Module({controllers:[SupplierAccounts,BoardController,PricingController,CatalogController,ImagesController,HealthController, MediaController, AuthController, ...extraControllers, ...viewControllers, ...routeControllers]})
class AppModule {}
async function bootstrap() {
  process.env.TZ ||= "Asia/Dhaka";
  await prisma.$connect();
  const app = await NestFactory.create(AppModule);
  app.enableShutdownHooks();
  app.setGlobalPrefix("api");
  await app.listen(Number(process.env.PORT || 4000));
}
bootstrap().catch(error => { console.error(error); process.exit(1); });
