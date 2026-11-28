import { Module } from "@nestjs/common";
import { EventEmitterModule } from "@nestjs/event-emitter";
import { CatsModule } from "./cats/cats.module";
import { CoreModule } from "./core/core.module";
import { OwnersModule } from "./owners/owners.module";

@Module({ imports: [EventEmitterModule.forRoot(), CoreModule, CatsModule, OwnersModule] })
export class AppModule {}
