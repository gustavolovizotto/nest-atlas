import { Controller, Delete, Get, Param, UseGuards } from "@nestjs/common";
import { RolesGuard } from "../auth/roles.guard";
import { OrdersService } from "./orders.service";

@Controller("orders")
export class OrdersController {
  constructor(private readonly orders: OrdersService) {}

  @Get()
  list(): string[] {
    return this.orders.list();
  }

  @UseGuards(RolesGuard)
  @Delete(":id")
  remove(@Param("id") id: string): string {
    return id;
  }
}
