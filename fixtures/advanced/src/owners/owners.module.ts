import { forwardRef, Module } from "@nestjs/common";
import { CatsModule } from "../cats/cats.module";
import { OwnersService } from "./owners.service";

@Module({
  imports: [forwardRef(() => CatsModule)],
  providers: [OwnersService],
  exports: [OwnersService],
})
export class OwnersModule {}
