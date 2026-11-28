import { Module } from "@nestjs/common";
import { APP_GUARD } from "@nestjs/core";
import { AuthGuard } from "./auth/auth.guard";
import { OrdersModule } from "./orders/orders.module";
import { SharedModule } from "./shared/shared.module";
import { UsersModule } from "./users/users.module";

@Module({
  imports: [SharedModule, UsersModule, OrdersModule],
  providers: [{ provide: APP_GUARD, useClass: AuthGuard }],
})
export class AppModule {}
