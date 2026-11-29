import { Injectable } from "@nestjs/common";
import { QueueConsumer } from "../../shared/queue/queue-consumer.decorator";

@Injectable()
@QueueConsumer("audit")
export class AuditConsumer {
  async process(): Promise<void> {}
}
