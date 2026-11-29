import { SetMetadata } from "@nestjs/common";

/** The project's own way of marking a queue consumer. */
export const QueueConsumer = (queue: string) => SetMetadata("queue", queue);
