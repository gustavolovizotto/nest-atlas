import { Injectable } from "@nestjs/common";
import { OnEvent } from "@nestjs/event-emitter";

@Injectable()
export class OwnersListener {
  @OnEvent("cat.created")
  handleCatCreated(): void {}
}
