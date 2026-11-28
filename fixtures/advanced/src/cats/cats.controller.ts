import { Controller, Get } from "@nestjs/common";
import { CatsService } from "./cats.service";

@Controller({ path: "cats", version: "2" })
export class CatsController {
  constructor(private readonly cats: CatsService) {}

  @Get()
  list(): string[] {
    return [];
  }
}
