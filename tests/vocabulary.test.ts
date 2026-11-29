import { spawnSync } from "node:child_process";
import * as fs from "node:fs";
import * as path from "node:path";
import { Project } from "ts-morph";
import { describe, expect, it } from "vitest";
import { loadConfig } from "../dist/config/config";
import { ClassIndex, deriveEntities, deriveGraph, deriveHandlers } from "../dist/static/derive";
import { scanDirectory, scanProject } from "../dist/static/scan";
import { CLI, fixture, FIXTURES } from "./helpers";

function scan(files: Record<string, string>) {
  const project = new Project({ useInMemoryFileSystem: true, compilerOptions: { experimentalDecorators: true } });
  for (const [name, text] of Object.entries(files)) project.createSourceFile(`/app/${name}`, text);
  return scanProject(project, { root: "/app", aliases: [] });
}

describe("lists built by code instead of written inline", () => {
  const facts = scan({
    "src/worker.module.ts": `
      const kind = process.env.KIND;
      const shared = [ClockModule, ...baseModules()];
      function baseModules() {
        return [CatalogModule];
      }
      function workerModules() {
        const base = [...shared, AuditModule];
        if (kind === "batch") return base;
        return [...base, ReportsModule, ...(kind === "priority" ? [PriorityModule] : [])];
      }
      const consumers = () => [StockConsumer].concat(extraConsumers);
      const extraConsumers = [ReportConsumer];
      @Module({ imports: workerModules(), providers: consumers() })
      export class WorkerModule {}
    `,
  });
  const mod = facts.modules[0];

  it("collects every module any branch can return", () => {
    expect(mod?.imports).toEqual(["ClockModule", "CatalogModule", "AuditModule", "ReportsModule", "PriorityModule"]);
  });

  it("follows arrow functions, constants declared inside functions and concat", () => {
    expect(mod?.providers.map((provider) => provider.name)).toEqual(["StockConsumer", "ReportConsumer"]);
  });

  it("gives the source-only graph of the multi fixture the worker's modules", () => {
    const graph = deriveGraph(new ClassIndex(scanDirectory(path.join(fixture("multi"), "src"), { root: fixture("multi") })));
    const worker = graph.modules.find((candidate) => candidate.name === "WorkerModule");
    // The union of the profiles: what the worker may import, not what one profile imports.
    expect(worker?.declaredImports).toEqual(["ClockModule", "CatalogModule", "ReportsModule"]);
  });
});

describe("MikroORM entities", () => {
  const facts = scan({
    "src/entities.ts": `
      export abstract class BaseEntity {
        @PrimaryKey() id!: number;
        @Property({ onCreate: () => new Date() }) createdAt = new Date();
      }
      @Entity({ tableName: "invoices" })
      export class Invoice extends BaseEntity {
        @Property({ length: 255 }) number!: string;
        @Property({ nullable: true }) paidAt?: Date;
        @Enum(() => InvoiceStatus) status!: InvoiceStatus;
        @ManyToOne(() => Customer) customer!: Customer;
        @OneToMany(() => InvoiceLine, (line) => line.invoice) lines = new Collection<InvoiceLine>(this);
        notPersisted?: string;
      }
      @Entity()
      export class Customer {
        @PrimaryKey() id!: number;
      }
    `,
  });
  const entities = deriveEntities(new ClassIndex(facts));
  const invoice = entities.find((entity) => entity.name === "Invoice");

  it("reads the table name from tableName", () => {
    expect(invoice?.table).toBe("invoices");
    expect(entities.find((entity) => entity.name === "Customer")?.table).toBeNull();
  });

  it("reads keys, properties, enums and relations, including inherited ones", () => {
    expect(invoice?.columns.map((column) => [column.name, column.kind, column.inheritedFrom])).toEqual([
      ["id", "primary", "BaseEntity"],
      ["createdAt", "column", "BaseEntity"],
      ["number", "column", null],
      ["paidAt", "column", null],
      ["status", "column", null],
      ["customer", "relation", null],
      ["lines", "relation", null],
    ]);
    expect(invoice?.columns.find((column) => column.name === "number")?.decorator).toEqual({ name: "Property", args: "{ length: 255 }" });
  });
});

describe("the project's own handler decorators", () => {
  const facts = scan({
    "src/consumers.ts": `
      @QueueConsumer("invoices")
      export class InvoiceConsumer {
        async process() {}
      }
      @QueueConsumer({ queue: "mail" })
      export class MailConsumer {
        async handle() {}
      }
      export class Reactions {
        @DomainEvent("invoice.paid") onPaid() {}
        @DomainEvent("invoice.voided") onVoided() {}
      }
    `,
  });
  const index = new ClassIndex(facts);

  it("are invisible until the vocabulary names them", () => {
    expect(deriveHandlers(index, () => null)).toEqual([]);
  });

  it("mark a class by its work method, or each decorated method", () => {
    const handlers = deriveHandlers(index, () => "BillingModule", [
      { decorator: "QueueConsumer", kind: "queue", method: "process" },
      { decorator: "DomainEvent", kind: "event", method: "process" },
    ]);
    expect(handlers.map((h) => `${h.kind} ${h.pattern} -> ${h.className}.${h.method}`)).toEqual([
      "event invoice.paid -> Reactions.onPaid",
      "event invoice.voided -> Reactions.onVoided",
      'queue { queue: "mail" } -> MailConsumer.process',
      "queue invoices -> InvoiceConsumer.process",
    ]);
  });
});

describe("init --config", () => {
  const COPY = path.join(FIXTURES, ".tmp-init-config");
  const run = (...args: string[]) =>
    spawnSync(process.execPath, [CLI, "init", "--config", "--cwd", COPY, ...args], { encoding: "utf8" });

  it("drafts a config from the source: one app per root module, layers from folders", () => {
    fs.rmSync(COPY, { recursive: true, force: true });
    fs.cpSync(fixture("multi"), COPY, { recursive: true, filter: (source) => path.basename(source) !== ".nest-atlas" });
    fs.rmSync(path.join(COPY, "atlas.config.json"));
    try {
      const printed = run("--print");
      expect(printed.stdout).toContain('"entry": "src/app.module.ts#AppModule"');
      expect(fs.existsSync(path.join(COPY, "atlas.config.json"))).toBe(false);

      expect(run().stdout).toContain("Review the apps, layers and rules, then run: npx nest-atlas check");
      // The draft has comments and still loads as a valid config.
      const { config } = loadConfig(COPY);
      expect(config.apps?.map((app) => [app.name, app.entry])).toEqual([
        ["api", "src/app.module.ts#AppModule"],
        ["worker", "src/worker/worker.module.ts#WorkerModule"],
      ]);
      expect(config.layers).toEqual({ modules: "src/modules/*" });
      expect(config.rules["handlers-registered"]).toBe("error");

      // The draft is usable as is.
      const check = spawnSync(process.execPath, [CLI, "check", "--cwd", COPY, "--json"], { encoding: "utf8" });
      expect((JSON.parse(check.stdout) as { targets: { app: string; ok: boolean }[] }).targets).toMatchObject([
        { app: "api", ok: true },
        { app: "worker", ok: true },
      ]);

      // A second run never overwrites what the team edited.
      fs.appendFileSync(path.join(COPY, "atlas.config.json"), "// edited\n");
      expect(run().stdout).toContain("already exists; it was not changed");
      expect(fs.readFileSync(path.join(COPY, "atlas.config.json"), "utf8")).toContain("// edited");
    } finally {
      fs.rmSync(COPY, { recursive: true, force: true });
    }
  });
});
