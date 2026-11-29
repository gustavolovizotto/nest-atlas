import { Module } from "@nestjs/common";
import { CatalogModule } from "../modules/catalog/catalog.module";
import { ReportsModule } from "../modules/reports/reports.module";
import { ClockModule } from "../shared/clock/clock.module";
import { ReportConsumer } from "./consumers/report.consumer";
import { StockConsumer } from "./consumers/stock.consumer";

const kind = process.env.WORKER_KIND ?? "default";

/**
 * Which modules the worker loads depends on its kind. The batch kind was trimmed down and
 * lost ReportsModule, but ReportConsumer is still registered below: that profile cannot start.
 */
function workerModules() {
  const base = [ClockModule, CatalogModule];
  if (kind === "batch") return base;
  return [...base, ReportsModule];
}

@Module({
  imports: workerModules(),
  providers: [ReportConsumer, StockConsumer],
})
export class WorkerModule {}
