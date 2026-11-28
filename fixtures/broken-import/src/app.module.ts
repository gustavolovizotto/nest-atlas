import { Module } from "@nestjs/common";

// Mimics env validation that runs while the file is imported.
if (!process.env.REQUIRED_SECRET) {
  throw new Error("REQUIRED_SECRET is required");
}

@Module({})
export class AppModule {}
