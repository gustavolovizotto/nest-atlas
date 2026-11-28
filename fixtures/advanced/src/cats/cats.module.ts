import { forwardRef, Module } from "@nestjs/common";
import { CoreModule } from "../core/core.module";
import { OwnersModule } from "../owners/owners.module";
import { CatsController } from "./cats.controller";
import { CatsService } from "./cats.service";

@Module({
  imports: [CoreModule, forwardRef(() => OwnersModule)],
  controllers: [CatsController],
  providers: [CatsService],
  exports: [CatsService],
})
export class CatsModule {}
