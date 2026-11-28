import { Module } from "@nestjs/common";
import { HealthController } from "./health.controller";
import { HealthService } from "./health.service";

// Mimics env validation that runs while the file is imported.
if (!process.env.REQUIRED_SECRET) {
  throw new Error("REQUIRED_SECRET is required");
}

@Module({ controllers: [HealthController], providers: [HealthService] })
export class AppModule {}
