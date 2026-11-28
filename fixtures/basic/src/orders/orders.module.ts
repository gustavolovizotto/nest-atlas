import { Module } from "@nestjs/common";
import { RolesGuard } from "../auth/roles.guard";
import { UsersModule } from "../users/users.module";
import { OrdersController } from "./orders.controller";
import { ORDERS_CONFIG, OrdersService } from "./orders.service";
import { RequestContext } from "./request-context";

@Module({
  imports: [UsersModule],
  controllers: [OrdersController],
  providers: [
    OrdersService,
    RequestContext,
    RolesGuard,
    { provide: ORDERS_CONFIG, useValue: { maxItems: Number(process.env.ORDERS_MAX_ITEMS ?? 10) } },
  ],
})
export class OrdersModule {}
