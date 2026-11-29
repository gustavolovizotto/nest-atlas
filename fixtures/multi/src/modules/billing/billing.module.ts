import { Module } from "@nestjs/common";
import { OrdersModule } from "../orders/orders.module";
import { BillingService } from "./billing.service";
import { LedgerWriter } from "./ledger-writer";

@Module({
  imports: [OrdersModule],
  providers: [BillingService, LedgerWriter],
  exports: [BillingService],
})
export class BillingModule {}
