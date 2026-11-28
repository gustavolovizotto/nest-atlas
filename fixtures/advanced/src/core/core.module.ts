import { Module } from "@nestjs/common";
import { DatabaseModule } from "../database/database.module";

const database = DatabaseModule.forRoot({ url: "postgres://nowhere/none" });

@Module({ imports: [database], exports: [database] })
export class CoreModule {}
