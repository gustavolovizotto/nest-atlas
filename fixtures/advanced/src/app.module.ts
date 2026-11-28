import { Module } from "@nestjs/common";
import { CatsModule } from "./cats/cats.module";
import { CoreModule } from "./core/core.module";
import { OwnersModule } from "./owners/owners.module";

@Module({ imports: [CoreModule, CatsModule, OwnersModule] })
export class AppModule {}
