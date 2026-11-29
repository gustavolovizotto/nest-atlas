import { spawnSync } from "node:child_process";
import * as fs from "node:fs";
import * as path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { runCheck, type CheckResult } from "../dist/check/check";
import { buildLayers, globToRegExp } from "../dist/rules/engine";
import { ConfigSchema, loadConfig } from "../dist/config/config";
import { CLI, fixture, FIXTURES } from "./helpers";

/** A private, editable copy of the `multi` fixture. It resolves fixtures/node_modules. */
function copyOfMulti(name: string): string {
  const target = path.join(FIXTURES, `.tmp-check-${name}`);
  fs.rmSync(target, { recursive: true, force: true });
  fs.cpSync(fixture("multi"), target, {
    recursive: true,
    filter: (source) => ![".nest-atlas", "dist"].includes(path.basename(source)),
  });
  return target;
}

const edit = (root: string, file: string, from: string, to: string) => {
  const full = path.join(root, file);
  const text = fs.readFileSync(full, "utf8");
  if (!text.includes(from)) throw new Error(`${file} does not contain: ${from}`);
  fs.writeFileSync(full, text.replace(from, to));
};

const setRules = (root: string, change: (config: Record<string, unknown>) => void) => {
  const file = path.join(root, "atlas.config.json");
  const config = JSON.parse(fs.readFileSync(file, "utf8").replace(/^\s*\/\/.*$/gm, "")) as Record<string, unknown>;
  change(config);
  fs.writeFileSync(file, JSON.stringify(config, null, 2));
};

const violationsOf = (result: CheckResult, rule: string) =>
  result.rules.violations.filter((violation) => violation.rule === rule);

describe("apps and profiles", () => {
  let result: CheckResult;
  beforeAll(async () => {
    result = await runCheck({ cwd: fixture("multi"), useCache: false });
  });

  it("loads every app under every profile declared in the config", () => {
    expect(result.targets.map((outcome) => [outcome.label, outcome.ok])).toEqual([
      ["api", true],
      ["worker", true],
      ["worker / priority", true],
      ["worker / batch", false],
    ]);
  });

  it("maps each profile as its own graph", () => {
    const names = (label: string) =>
      result.targets
        .find((outcome) => outcome.label === label)
        ?.map?.modules.filter((mod) => mod.origin === "app")
        .map((mod) => mod.name);
    expect(names("api")).toEqual(["AppModule", "BillingModule", "CatalogModule", "ClockModule", "OrdersModule"]);
    expect(names("worker")).toEqual(["CatalogModule", "ClockModule", "ReportsModule", "WorkerModule"]);
    expect(result.targets[1]?.map?.project).toMatchObject({ app: "worker", profile: "default" });
  });

  it("explains a profile that cannot start: what is missing and which module provides it", () => {
    const batch = result.targets.find((outcome) => outcome.label === "worker / batch");
    expect(batch?.failure?.message).toContain("Nest can't resolve dependencies of the ReportConsumer (?, Clock)");
    expect(batch?.failure?.explanation).toMatch(
      /^ExportService is provided by ReportsModule \(src\/modules\/reports\/reports\.module\.ts:\d+\)\. In worker \/ batch, WorkerModule cannot reach it: ReportsModule is not among the modules WorkerModule imports here\.$/,
    );
    expect(result.passed).toBe(false);
  });

  it("recognizes the project's own handler decorator, from the vocabulary", () => {
    const worker = result.targets.find((outcome) => outcome.label === "worker")?.map;
    expect(worker?.handlers.map((h) => `${h.kind} ${h.pattern} ${h.className}.${h.method} ${h.moduleName}`)).toEqual([
      "queue audit AuditConsumer.process null",
      "queue reports ReportConsumer.process WorkerModule",
      "queue stock StockConsumer.process WorkerModule",
    ]);
  });

  it("checks one app, or one profile, when asked", async () => {
    const api = await runCheck({ cwd: fixture("multi"), app: "api" });
    expect(api.targets.map((outcome) => outcome.label)).toEqual(["api"]);
    const batch = await runCheck({ cwd: fixture("multi"), app: "worker/batch" });
    expect(batch.targets.map((outcome) => outcome.label)).toEqual(["worker / batch"]);
    await expect(runCheck({ cwd: fixture("multi"), app: "nope" })).rejects.toThrow(/No app or profile "nope"\. Declared: api\/default/);
  });

  it("treats a project without a config as one app with one profile", async () => {
    const basic = await runCheck({ cwd: fixture("basic") });
    expect(basic.targets.map((outcome) => [outcome.label, outcome.ok])).toEqual([["app", true]]);
    expect(basic.configFile).toBeNull();
    expect(basic.passed).toBe(true);
  });
});

describe("rules", () => {
  const roots: string[] = [];
  const project = (name: string) => {
    const root = copyOfMulti(name);
    roots.push(root);
    return root;
  };
  afterAll(() => roots.forEach((root) => fs.rmSync(root, { recursive: true, force: true })));

  it("handlers-registered: a consumer no module registers, in any app", async () => {
    // Checking one app alone cannot tell: the consumers are registered in another app.
    const partial = await runCheck({ cwd: fixture("multi"), app: "api" });
    expect(violationsOf(partial, "handlers-registered")).toHaveLength(0);

    const result = await runCheck({ cwd: fixture("multi") });
    const [violation] = violationsOf(result, "handlers-registered");
    expect(violation).toMatchObject({ subject: "AuditConsumer", severity: "error", file: "src/worker/consumers/audit.consumer.ts" });
    // Registered consumers are not reported, even though one app does not load them.
    expect(violationsOf(result, "handlers-registered")).toHaveLength(1);
  });

  it("routes-guarded: only where no app-wide guard exists and the route is not marked public", async () => {
    const root = project("guards");
    const before = await runCheck({ cwd: root, app: "api" });
    expect(violationsOf(before, "routes-guarded").map((v) => [v.subject, v.severity])).toEqual([
      ["GET /catalog", "warn"],
      ["GET /orders", "warn"],
    ]);
    // Warnings do not fail the check.
    expect(before.rules.violations.some((v) => v.isNew && v.severity === "error" && v.rule === "routes-guarded")).toBe(false);

    fs.writeFileSync(
      path.join(root, "src/shared/public.decorator.ts"),
      'import { SetMetadata } from "@nestjs/common";\nexport const Public = () => SetMetadata("public", true);\n',
    );
    edit(root, "src/modules/catalog/catalog.controller.ts", 'import { CatalogService }', 'import { Public } from "../../shared/public.decorator";\nimport { CatalogService }');
    edit(root, "src/modules/catalog/catalog.controller.ts", "  @Get()", "  @Public()\n  @Get()");
    const after = await runCheck({ cwd: root, app: "api" });
    expect(violationsOf(after, "routes-guarded").map((v) => v.subject)).toEqual(["GET /orders"]);
  });

  it("layer-imports: a domain module importing an integration module", async () => {
    const root = project("layers");
    fs.mkdirSync(path.join(root, "src/integrations/payments"), { recursive: true });
    fs.writeFileSync(
      path.join(root, "src/integrations/payments/payments.module.ts"),
      'import { Module } from "@nestjs/common";\n\n@Module({})\nexport class PaymentsModule {}\n',
    );
    edit(root, "src/modules/orders/orders.module.ts", 'import { OrdersController }', 'import { PaymentsModule } from "../../integrations/payments/payments.module";\nimport { OrdersController }');
    edit(root, "src/modules/orders/orders.module.ts", "imports: [CatalogModule]", "imports: [CatalogModule, PaymentsModule]");

    const result = await runCheck({ cwd: root, app: "api" });
    const [violation] = violationsOf(result, "layer-imports");
    expect(violation?.message).toBe(
      "OrdersModule (domain) imports PaymentsModule (integration); domain may import only from domain, shared",
    );
    expect(violation).toMatchObject({ file: "src/modules/orders/orders.module.ts", severity: "error", isNew: true });
    expect(result.passed).toBe(false);
  });

  it("class-injects: a controller reaching past its service", async () => {
    const root = project("injects");
    edit(root, "src/modules/catalog/catalog.controller.ts", 'import { CatalogService }', 'import { CatalogRepository } from "./catalog.repository";\nimport { CatalogService }');
    edit(root, "src/modules/catalog/catalog.controller.ts", "constructor(private readonly catalog: CatalogService) {}", "constructor(private readonly catalog: CatalogService, private readonly repository: CatalogRepository) {}");
    const result = await runCheck({ cwd: root, app: "api" });
    expect(violationsOf(result, "class-injects").map((v) => v.message)).toEqual([
      "CatalogController injects CatalogRepository; classes matching *Controller may not inject *Repository",
    ]);
  });

  it("not-visible: a class that must stay inside its module gets exported", async () => {
    const root = project("visible");
    edit(root, "src/modules/billing/billing.module.ts", "exports: [BillingService]", "exports: [BillingService, LedgerWriter]");
    const result = await runCheck({ cwd: root, app: "api" });
    expect(violationsOf(result, "not-visible").map((v) => v.message)).toEqual([
      "LedgerWriter is exported by BillingModule; it must not be reachable outside it",
    ]);
  });

  it("no-duplicate-provider: the same class in two modules", async () => {
    const root = project("duplicate");
    edit(root, "src/modules/orders/orders.module.ts", 'import { OrdersController }', 'import { CatalogService } from "../catalog/catalog.service";\nimport { CatalogRepository } from "../catalog/catalog.repository";\nimport { OrdersController }');
    edit(root, "src/modules/orders/orders.module.ts", "providers: [OrdersService]", "providers: [OrdersService, CatalogService, CatalogRepository]");
    const result = await runCheck({ cwd: root, app: "api" });
    expect(violationsOf(result, "no-duplicate-provider").map((v) => v.message).sort()).toEqual([
      "CatalogRepository is registered in the providers of CatalogModule and OrdersModule",
      "CatalogService is registered in the providers of CatalogModule and OrdersModule",
    ]);
  });

  it("no-unused-exports and request-scope-budget: off by default, on when configured", async () => {
    const root = project("optional");
    // All apps are checked: "nobody uses this export" is a statement about the whole project.
    setRules(root, (config) => {
      const apps = config.apps as { profiles?: { name: string }[] }[];
      for (const app of apps) app.profiles = app.profiles?.filter((profile) => profile.name !== "batch");
    });
    const off = await runCheck({ cwd: root });
    expect(violationsOf(off, "no-unused-exports")).toHaveLength(0);

    setRules(root, (config) => {
      (config.rules as Record<string, unknown>)["no-unused-exports"] = "warn";
      (config.rules as Record<string, unknown>)["request-scope-budget"] = ["error", { max: 0 }];
    });
    edit(root, "src/shared/clock/clock.ts", "@Injectable()", "@Injectable({ scope: Scope.REQUEST })");
    edit(root, "src/shared/clock/clock.ts", 'import { Injectable }', 'import { Injectable, Scope }');
    const on = await runCheck({ cwd: root });
    // BillingService is exported and nothing outside BillingModule injects it.
    expect(violationsOf(on, "no-unused-exports").map((v) => v.subject)).toEqual(["BillingModule.BillingService"]);
    expect(violationsOf(on, "request-scope-budget")[0]?.message).toContain(
      "Clock is request-scoped and makes 3 other classes request-scoped (limit 0): BillingService, OrdersController, OrdersService",
    );
  });

  it("reports a rule name it does not know and options it cannot use, instead of ignoring them", async () => {
    const root = project("config");
    setRules(root, (config) => {
      (config.rules as Record<string, unknown>)["no-circular-moduls"] = "error";
      (config.rules as Record<string, unknown>)["layer-imports"] = ["error", { alow: {} }];
    });
    const result = await runCheck({ cwd: root, app: "api" });
    expect(result.rules.unknownRules).toEqual(["no-circular-moduls"]);
    expect(violationsOf(result, "layer-imports")[0]?.message).toContain('The options of "layer-imports" in atlas.config.json are not valid');
  });
});

describe("baseline", () => {
  const root = copyOfMulti("baseline");
  // Without the broken profile, so that the outcome depends on the rules alone.
  setRules(root, (config) => {
    const apps = config.apps as { profiles?: { name: string }[] }[];
    for (const app of apps) app.profiles = app.profiles?.filter((profile) => profile.name !== "batch");
  });
  afterAll(() => fs.rmSync(root, { recursive: true, force: true }));
  const cli = (...args: string[]) => spawnSync(process.execPath, [CLI, "check", "--cwd", root, ...args], { encoding: "utf8" });

  it("fails on the existing error, then accepts it as known, then fails only on a new one", () => {
    const first = cli();
    expect(first.status).toBe(1);
    expect(first.stdout).toContain("error  handlers-registered");
    expect(first.stdout).toContain("1 new error, 2 new warnings.");

    const update = cli("--update-baseline");
    expect(update.stdout).toContain("atlas.baseline.json now lists 3 known violations. Commit it.");
    const stored = JSON.parse(fs.readFileSync(path.join(root, "atlas.baseline.json"), "utf8")) as { violations: string[] };
    expect(stored.violations).toEqual(["handlers-registered|AuditConsumer", "routes-guarded|GET /catalog", "routes-guarded|GET /orders"]);

    const accepted = cli();
    expect(accepted.status).toBe(0);
    expect(accepted.stdout).toContain("3 known (baseline).");
    expect(accepted.stdout).not.toContain("handlers-registered");
    expect(cli("--all").stdout).toContain("handlers-registered  (known)");

    edit(root, "src/modules/billing/billing.module.ts", "exports: [BillingService]", "exports: [BillingService, LedgerWriter]");
    const regressed = cli();
    expect(regressed.status).toBe(1);
    expect(regressed.stdout).toContain("error  not-visible");
    expect(regressed.stdout).toContain("1 new error, 3 known (baseline).");
  });

  it("notices when a known violation was fixed, so the baseline can shrink", () => {
    edit(root, "src/modules/billing/billing.module.ts", "exports: [BillingService, LedgerWriter]", "exports: [BillingService]");
    fs.rmSync(path.join(root, "src/worker/consumers/audit.consumer.ts"));
    const result = cli();
    expect(result.status).toBe(0);
    expect(result.stdout).toContain("1 baseline entry is fixed: run `nest-atlas check --update-baseline` to shrink the baseline.");
  });

  it("prints the whole result as JSON for CI", () => {
    const parsed = JSON.parse(cli("--json").stdout) as { passed: boolean; targets: { app: string; ok: boolean }[]; violations: { key: string; isNew: boolean }[] };
    expect(parsed.passed).toBe(true);
    expect(parsed.targets.map((target) => [target.app, target.ok])).toEqual([["api", true], ["worker", true], ["worker", true]]);
    expect(parsed.violations.every((violation) => !violation.isNew)).toBe(true);
  });
});

describe("config file and patterns", () => {
  it("stops on a config it cannot read, saying where the problem is", () => {
    const root = copyOfMulti("badconfig");
    try {
      fs.writeFileSync(path.join(root, "atlas.config.json"), '{ "apps": [{ "name": "api" }], "rulez": {} }');
      const result = spawnSync(process.execPath, [CLI, "check", "--cwd", root], { encoding: "utf8" });
      expect(result.status).toBe(1);
      expect(result.stderr).toContain("atlas.config.json has problems:");
      expect(result.stderr).toContain("apps.0.entry");
      expect(result.stderr).toMatch(/rulez|Unrecognized key/);

      fs.writeFileSync(path.join(root, "atlas.config.json"), '{ "apps": [{ "name": "a", "entry": "x" }, { "name": "a", "entry": "y" }] }');
      expect(() => loadConfig(root)).toThrow('two apps are named "a"');
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  it("matches names and paths with * and **", () => {
    expect(globToRegExp("*Controller").test("OrdersController")).toBe(true);
    expect(globToRegExp("*Controller").test("OrdersService")).toBe(false);
    expect(globToRegExp("src/modules/*").test("src/modules/orders")).toBe(true);
    expect(globToRegExp("src/modules/*").test("src/modules/orders/sub")).toBe(false);
    expect(globToRegExp("src/**/dto").test("src/modules/orders/dto")).toBe(true);
  });

  it("assigns files to layers by folder", () => {
    const layers = buildLayers(ConfigSchema.parse({ layers: { domain: "src/modules/*", shared: ["src/shared/*", "src/common"] } }));
    expect(layers.of("src/modules/orders/orders.module.ts")).toBe("domain");
    expect(layers.of("src/shared/clock/clock.module.ts")).toBe("shared");
    expect(layers.of("src/common/x.ts")).toBe("shared");
    expect(layers.of("src/app.module.ts")).toBeNull();
    expect(layers.of(null)).toBeNull();
  });
});
