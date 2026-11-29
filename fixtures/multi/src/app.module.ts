import { Module } from "@nestjs/common";
import { BillingModule } from "./modules/billing/billing.module";
import { CatalogModule } from "./modules/catalog/catalog.module";
import { OrdersModule } from "./modules/orders/orders.module";
import { ClockModule } from "./shared/clock/clock.module";

@Module({ imports: [ClockModule, CatalogModule, OrdersModule, BillingModule] })
export class AppModule {}
