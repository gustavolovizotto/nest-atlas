#!/usr/bin/env node
// Plants architecture defects, one at a time, in a generated app and measures whether
// `nest-atlas check` catches each one and how long it takes.
//
// The 20 defects are of the seven kinds the tool claims to catch. Four more, of kinds it does
// not claim, are run alongside and reported separately, so the result shows where it stops.
//
// Usage: node eval/defects.mjs [modules=150] [--json]
// Needs `npm run build` and `npm run fixtures:install`.
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, "..");
const require = createRequire(import.meta.url);
const { runCheck } = require(join(root, "dist", "check", "check.js"));

const size = Number(process.argv.find((arg) => /^\d+$/.test(arg)) ?? 150);
const asJson = process.argv.includes("--json");
const app = join(root, "fixtures", ".generated", `defects-${size}`);
execFileSync(process.execPath, [join(root, "scripts", "generate-app.mjs"), String(size), app], { stdio: "pipe" });
const meta = JSON.parse(readFileSync(join(app, "generated.json"), "utf8"));

const pascal = (name) => name.replace(/(^|-)([a-z0-9])/g, (_, __, letter) => letter.toUpperCase());
const mod = (name) => `src/modules/${name}/${name}.module.ts`;
const svc = (name) => `src/modules/${name}/${name}.service.ts`;
const ctl = (name) => `src/modules/${name}/${name}.controller.ts`;

// Domains chosen so that none depends on another, directly or not: a planted edge between
// them is the only thing connecting them.
const closure = (name, seen = new Set()) => {
  for (const dep of meta.dependencies[name] ?? []) if (!seen.has(dep)) closure(dep, seen.add(dep));
  return seen;
};
const independent = (a, b) => !closure(a).has(b) && !closure(b).has(a);
const D = meta.domains;
const A = D[Math.floor(D.length * 0.7)];
const B = D.find((name) => name !== A && independent(A, name));
const C = D.find((name) => ![A, B].includes(name) && independent(A, name) && independent(B, name));
const G = meta.integrations[0];
const inWorker = new Set([...meta.workerLight, ...meta.workerHeavy].flatMap((name) => [name, ...closure(name)]));
const inLight = new Set(meta.workerLight.flatMap((name) => [name, ...closure(name)]));
const heavyOnly = meta.workerHeavy.find((name) => !inLight.has(name));
const apiOnly = D.find((name) => !inWorker.has(name));

/** A reversible set of edits to the app. */
class Patch {
  constructor() {
    this.original = new Map();
    this.created = [];
  }
  edit(file, from, to) {
    const full = join(app, file);
    const text = readFileSync(full, "utf8");
    if (!text.includes(from)) throw new Error(`${file} does not contain: ${from}`);
    if (!this.original.has(full)) this.original.set(full, text);
    writeFileSync(full, text.replace(from, to));
  }
  create(file, content) {
    const full = join(app, file);
    if (existsSync(full)) throw new Error(`${file} already exists`);
    mkdirSync(dirname(full), { recursive: true });
    writeFileSync(full, content);
    this.created.push(full);
  }
  revert() {
    for (const [full, text] of this.original) writeFileSync(full, text);
    for (const full of this.created) rmSync(full, { force: true });
  }
}

const importModule = (patch, into, name, { lazy = false } = {}) => {
  const Name = `${pascal(name)}Module`;
  const path = into.startsWith("src/modules/") ? `../${name}/${name}.module` : `../modules/${name}/${name}.module`;
  if (lazy) patch.edit(into, 'import { Module } from "@nestjs/common";', 'import { forwardRef, Module } from "@nestjs/common";');
  patch.edit(into, "\n@Module({", `import { ${Name} } from "${path}";\n\n@Module({`);
  patch.edit(into, "imports: [", `imports: [${lazy ? `forwardRef(() => ${Name})` : Name}, `);
};
const injectService = (patch, into, name, { lazy = false } = {}) => {
  const Name = `${pascal(name)}Service`;
  patch.edit(svc(into), "\n@Injectable()", `import { ${Name} } from "../${name}/${name}.service";\n\n@Injectable()`);
  if (lazy) patch.edit(svc(into), 'import { Injectable } from "@nestjs/common";', 'import { forwardRef, Inject, Injectable } from "@nestjs/common";');
  patch.edit(
    svc(into),
    "    private readonly clock: ClockService,",
    `    private readonly clock: ClockService,\n    ${lazy ? `@Inject(forwardRef(() => ${Name})) ` : ""}private readonly planted: ${Name},`,
  );
};

const starts = (label) => (result) => result.targets.some((t) => !t.ok && (!label || t.label === label));
const rule = (name, subject) => (result) =>
  result.rules.violations.some((v) => v.rule === name && v.isNew && (!subject || v.subject.includes(subject)));

const DEFECTS = [
  // --- injection without the import that makes it possible ---
  { id: "inject-unimported-module", kind: "injection without import", caught: starts(), plant: (p) => injectService(p, A, B) },
  {
    id: "inject-unexported-provider",
    kind: "injection without import",
    caught: starts(),
    plant: (p) => {
      importModule(p, mod(A), B);
      p.edit(svc(A), "\n@Injectable()", `import { ${pascal(B)}Repository } from "../${B}/${B}.repository";\n\n@Injectable()`);
      p.edit(svc(A), "    private readonly clock: ClockService,", `    private readonly clock: ClockService,\n    private readonly planted: ${pascal(B)}Repository,`);
    },
  },
  {
    id: "inject-unregistered-class",
    kind: "injection without import",
    caught: starts(),
    plant: (p) => {
      p.create(`src/modules/${A}/pricing.service.ts`, 'import { Injectable } from "@nestjs/common";\n\n@Injectable()\nexport class PricingService {}\n');
      p.edit(svc(A), "\n@Injectable()", 'import { PricingService } from "./pricing.service";\n\n@Injectable()');
      p.edit(svc(A), "    private readonly clock: ClockService,", "    private readonly clock: ClockService,\n    private readonly planted: PricingService,");
    },
  },
  {
    id: "inject-unknown-token",
    kind: "injection without import",
    caught: starts(),
    plant: (p) => {
      p.edit(svc(A), 'import { Injectable } from "@nestjs/common";', 'import { Inject, Injectable } from "@nestjs/common";');
      p.edit(svc(A), "    private readonly clock: ClockService,", '    private readonly clock: ClockService,\n    @Inject("FEATURE_FLAGS") private readonly planted: unknown,');
    },
  },
  {
    id: "integration-injects-unimported",
    kind: "injection without import",
    caught: starts(),
    plant: (p) => {
      const file = `src/integrations/${G}/${G}.client.ts`;
      p.edit(file, "\n@Injectable()", `import { ${pascal(A)}Service } from "../../modules/${A}/${A}.service";\n\n@Injectable()`);
      p.edit(file, "  constructor(\n", `  constructor(\n    private readonly planted: ${pascal(A)}Service,\n`);
    },
  },
  // --- a profile that lacks a module something in it needs ---
  {
    id: "profile-missing-module",
    kind: "profile without module",
    caught: (result) => starts("worker / light")(result) && result.targets.find((t) => t.label === "worker")?.ok === true,
    plant: (p) => {
      p.create("src/worker/reporter.ts", `import { Injectable } from "@nestjs/common";\nimport { ${pascal(heavyOnly)}Service } from "../modules/${heavyOnly}/${heavyOnly}.service";\n\n@Injectable()\nexport class Reporter {\n  constructor(private readonly source: ${pascal(heavyOnly)}Service) {}\n}\n`);
      p.edit("src/worker/worker.module.ts", "\nconst light", 'import { Reporter } from "./reporter";\n\nconst light');
      p.edit("src/worker/worker.module.ts", "providers: [", "providers: [Reporter, ");
    },
  },
  {
    id: "app-missing-module",
    kind: "profile without module",
    caught: (result) => starts("worker")(result) && result.targets.find((t) => t.label === "api")?.ok === true,
    plant: (p) => {
      p.create("src/worker/exporter.ts", `import { Injectable } from "@nestjs/common";\nimport { ${pascal(apiOnly)}Service } from "../modules/${apiOnly}/${apiOnly}.service";\n\n@Injectable()\nexport class Exporter {\n  constructor(private readonly source: ${pascal(apiOnly)}Service) {}\n}\n`);
      p.edit("src/worker/worker.module.ts", "\nconst light", 'import { Exporter } from "./exporter";\n\nconst light');
      p.edit("src/worker/worker.module.ts", "providers: [", "providers: [Exporter, ");
    },
  },
  // --- cycles ---
  { id: "module-cycle-plain", kind: "cycle", caught: (r) => starts()(r) && rule("no-circular-modules")(r), plant: (p) => (importModule(p, mod(A), B), importModule(p, mod(B), A)) },
  {
    id: "module-cycle-forwardref",
    kind: "cycle",
    caught: rule("no-circular-modules"),
    plant: (p) => (importModule(p, mod(A), B, { lazy: true }), importModule(p, mod(B), A, { lazy: true })),
  },
  {
    id: "module-cycle-of-three",
    kind: "cycle",
    caught: rule("no-circular-modules"),
    plant: (p) => (importModule(p, mod(A), B, { lazy: true }), importModule(p, mod(B), C, { lazy: true }), importModule(p, mod(C), A, { lazy: true })),
  },
  {
    id: "injection-cycle",
    kind: "cycle",
    caught: rule("no-circular-injection"),
    plant: (p) => {
      importModule(p, mod(A), B, { lazy: true });
      importModule(p, mod(B), A, { lazy: true });
      injectService(p, A, B, { lazy: true });
      injectService(p, B, A, { lazy: true });
    },
  },
  // --- layers and who may inject what ---
  {
    id: "domain-imports-integration",
    kind: "layer violated",
    caught: rule("layer-imports", `${pascal(A)}Module>`),
    plant: (p) => {
      p.edit(mod(A), "\n@Module({", `import { ${pascal(G)}Module } from "../../integrations/${G}/${G}.module";\n\n@Module({`);
      p.edit(mod(A), "imports: [", `imports: [${pascal(G)}Module, `);
    },
  },
  {
    id: "shared-imports-domain",
    kind: "layer violated",
    caught: rule("layer-imports", "ClockModule>"),
    plant: (p) => {
      p.edit("src/shared/clock/clock.module.ts", "\n@Global()", `import { ${pascal(A)}Module } from "../../modules/${A}/${A}.module";\n\n@Global()`);
      p.edit("src/shared/clock/clock.module.ts", "@Module({ providers", `@Module({ imports: [${pascal(A)}Module], providers`);
    },
  },
  {
    id: "controller-injects-repository",
    kind: "layer violated",
    caught: rule("class-injects", `${pascal(A)}Controller>`),
    plant: (p) => {
      p.edit(ctl(A), `import { ${pascal(A)}Service }`, `import { ${pascal(A)}Repository } from "./${A}.repository";\nimport { ${pascal(A)}Service }`);
      p.edit(ctl(A), `constructor(private readonly service: ${pascal(A)}Service) {}`, `constructor(private readonly service: ${pascal(A)}Service, private readonly repository: ${pascal(A)}Repository) {}`);
    },
  },
  // --- the same class registered twice ---
  {
    id: "service-in-two-modules",
    kind: "duplicated class",
    caught: rule("no-duplicate-provider", `${pascal(B)}Service`),
    plant: (p) => {
      p.edit(mod(A), "\n@Module({", `import { ${pascal(B)}Service } from "../${B}/${B}.service";\nimport { ${pascal(B)}Repository } from "../${B}/${B}.repository";\n\n@Module({`);
      p.edit(mod(A), "providers: [", `providers: [${pascal(B)}Service, ${pascal(B)}Repository, `);
      // The copy needs what the original needs, or the app would simply fail to start.
      for (const dep of meta.dependencies[B] ?? []) importModule(p, mod(A), dep);
    },
  },
  {
    id: "global-service-registered-again",
    kind: "duplicated class",
    caught: rule("no-duplicate-provider", "ClockService"),
    plant: (p) => {
      p.edit(mod(A), "\n@Module({", 'import { ClockService } from "../../shared/clock/clock.service";\n\n@Module({');
      p.edit(mod(A), "providers: [", "providers: [ClockService, ");
    },
  },
  // --- a handler nobody registers ---
  {
    id: "event-listener-unregistered",
    kind: "handler without registration",
    caught: rule("handlers-registered", "StockListener"),
    plant: (p) =>
      p.create(`src/modules/${A}/stock.listener.ts`, 'import { Injectable } from "@nestjs/common";\nimport { OnEvent } from "@nestjs/event-emitter";\n\n@Injectable()\nexport class StockListener {\n  @OnEvent("stock.changed")\n  handle(): void {}\n}\n'),
  },
  {
    id: "scheduled-job-unregistered",
    kind: "handler without registration",
    caught: rule("handlers-registered", "CleanupJob"),
    plant: (p) =>
      p.create(`src/modules/${B}/cleanup.job.ts`, 'import { Injectable } from "@nestjs/common";\nimport { Cron } from "@nestjs/schedule";\n\n@Injectable()\nexport class CleanupJob {\n  @Cron("0 3 * * *")\n  run(): void {}\n}\n'),
  },
  // --- routes left without a guard ---
  {
    id: "worker-loses-guard",
    kind: "route without guard",
    caught: (r) => r.rules.violations.some((v) => v.rule === "routes-guarded" && v.isNew && v.targets.includes("worker") && !v.targets.includes("api")),
    plant: (p) => p.edit("src/worker/worker.module.ts", "  providers: [{ provide: APP_GUARD, useClass: AuthGuard }],\n", "  providers: [],\n"),
  },
  {
    id: "api-loses-guard",
    kind: "route without guard",
    caught: (r) => r.rules.violations.some((v) => v.rule === "routes-guarded" && v.isNew && v.targets.includes("api")),
    plant: (p) => p.edit("src/app.module.ts", "  providers: [{ provide: APP_GUARD, useClass: AuthGuard }],\n", "  providers: [],\n"),
  },
];

// Kinds the tool does not claim to catch with this configuration. Run to show where it stops.
const BEYOND = [
  {
    id: "module-no-app-imports",
    kind: "module that no app loads",
    caught: (r) => !r.passed,
    plant: (p) => p.create("src/modules/orphan/orphan.module.ts", 'import { Controller, Get, Module } from "@nestjs/common";\n\n@Controller("orphan")\nexport class OrphanController {\n  @Get()\n  list(): string[] {\n    return [];\n  }\n}\n\n@Module({ controllers: [OrphanController] })\nexport class OrphanModule {}\n'),
  },
  {
    id: "two-handlers-same-route",
    kind: "two handlers for one route",
    caught: (r) => !r.passed,
    plant: (p) => p.edit(ctl(A), '  @Get(":id")', '  @Get()\n  listAgain(): string[] {\n    return [];\n  }\n\n  @Get(":id")'),
  },
  {
    id: "request-scope-spreads",
    kind: "request scope spreading (rule off in this config)",
    caught: (r) => !r.passed,
    plant: (p) => {
      p.edit("src/shared/clock/clock.service.ts", 'import { Injectable } from "@nestjs/common";', 'import { Injectable, Scope } from "@nestjs/common";');
      p.edit("src/shared/clock/clock.service.ts", "@Injectable()", "@Injectable({ scope: Scope.REQUEST })");
    },
  },
  {
    id: "export-nobody-uses",
    kind: "unused export (rule off in this config)",
    caught: (r) => !r.passed,
    plant: (p) => p.edit(mod(A), `exports: [${pascal(A)}Service]`, `exports: [${pascal(A)}Service, ${pascal(A)}Repository]`),
  },
];

async function measure(defect) {
  const patch = new Patch();
  try {
    defect.plant(patch);
    const started = Date.now();
    const result = await runCheck({ cwd: app });
    return { id: defect.id, kind: defect.kind, caught: Boolean(defect.caught(result)), ms: Date.now() - started };
  } finally {
    patch.revert();
  }
}

const clean = await (async () => {
  const started = Date.now();
  const result = await runCheck({ cwd: app, useCache: false });
  return { passed: result.passed, violations: result.rules.violations.length, ms: Date.now() - started, targets: result.targets.length };
})();

const planted = [];
for (const defect of DEFECTS) planted.push(await measure(defect));
const beyond = [];
for (const defect of BEYOND) beyond.push(await measure(defect));
const after = await runCheck({ cwd: app });

const summary = {
  modules: size,
  targets: clean.targets,
  clean,
  cleanAfterReverting: after.passed && after.rules.violations.length === 0,
  caught: planted.filter((entry) => entry.caught).length,
  planted: planted.length,
  slowestMs: Math.max(...planted.map((entry) => entry.ms)),
  medianMs: [...planted.map((entry) => entry.ms)].sort((a, b) => a - b)[Math.floor(planted.length / 2)],
  defects: planted,
  beyond,
};

if (asJson) {
  console.log(JSON.stringify(summary, null, 2));
} else {
  console.log(`App of ${size} modules, ${clean.targets} apps/profiles. Clean check: ${clean.passed ? "passes" : "FAILS"}, ${clean.violations} violations, ${clean.ms} ms.\n`);
  for (const entry of planted) console.log(`${entry.caught ? "caught" : "MISSED"}  ${String(entry.ms).padStart(5)} ms  ${entry.kind.padEnd(30)} ${entry.id}`);
  console.log(`\n${summary.caught} of ${summary.planted} caught. Median ${summary.medianMs} ms, slowest ${summary.slowestMs} ms.`);
  console.log(`Clean again after reverting: ${summary.cleanAfterReverting ? "yes" : "NO"}.\n`);
  console.log("Kinds the tool does not claim, with this config:");
  for (const entry of beyond) console.log(`${entry.caught ? "caught" : "missed"}  ${String(entry.ms).padStart(5)} ms  ${entry.kind}`);
}
