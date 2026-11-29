import { Injectable } from "@nestjs/common";
import { Clock } from "../../shared/clock/clock";
import { CatalogService } from "../catalog/catalog.service";

@Injectable()
export class OrdersService {
  constructor(
    private readonly catalog: CatalogService,
    private readonly clock: Clock,
  ) {}

  list(): string[] {
    return this.catalog.list();
  }
}
