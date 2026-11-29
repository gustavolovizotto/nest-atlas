import { Injectable } from "@nestjs/common";
import { ExportService } from "../../modules/reports/export.service";
import { Clock } from "../../shared/clock/clock";
import { QueueConsumer } from "../../shared/queue/queue-consumer.decorator";

@Injectable()
@QueueConsumer("reports")
export class ReportConsumer {
  constructor(
    private readonly exporter: ExportService,
    private readonly clock: Clock,
  ) {}

  async process(): Promise<void> {
    this.exporter.export();
  }
}
