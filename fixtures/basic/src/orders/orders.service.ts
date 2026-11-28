import { Inject, Injectable } from "@nestjs/common";
import { ClockService } from "../shared/clock.service";
import { UsersService } from "../users/users.service";

export const ORDERS_CONFIG = "ORDERS_CONFIG";

@Injectable()
export class OrdersService {
  constructor(
    private readonly users: UsersService,
    private readonly clock: ClockService,
    @Inject(ORDERS_CONFIG) private readonly config: { maxItems: number },
  ) {}

  list(): string[] {
    return this.users.list();
  }
}
