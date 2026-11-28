import { forwardRef, Module } from "@nestjs/common";
import { CatsModule } from "../cats/cats.module";
import { OwnersListener } from "./owners.listener";
import { OwnersService } from "./owners.service";

@Module({
  imports: [forwardRef(() => CatsModule)],
  providers: [OwnersService, OwnersListener],
  exports: [OwnersService],
})
export class OwnersModule {}
