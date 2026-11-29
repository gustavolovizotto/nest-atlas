import { Injectable } from "@nestjs/common";
import { CatalogService } from "../../modules/catalog/catalog.service";
import { QueueConsumer } from "../../shared/queue/queue-consumer.decorator";

@Injectable()
@QueueConsumer("stock")
export class StockConsumer {
  constructor(private readonly catalog: CatalogService) {}

  async process(): Promise<void> {
    this.catalog.list();
  }
}
