import { Injectable } from "@nestjs/common";
import { OrdersService } from "../orders/orders.service";
import { LedgerWriter } from "./ledger-writer";

@Injectable()
export class BillingService {
  constructor(
    private readonly orders: OrdersService,
    private readonly ledger: LedgerWriter,
  ) {}
}
