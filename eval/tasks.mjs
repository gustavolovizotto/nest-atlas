#!/usr/bin/env node
// Measures whether an AI agent finishes code-writing tasks with the architecture intact more
// often when it has nest-atlas. Each task runs twice in a fresh Claude Code session, on its
// own copy of a generated app:
//   baseline: the agent has Read, Edit, Write, Grep and Glob.
//   atlas:    the same, plus the nest-atlas MCP server and its hook.
// Neither can run a shell, so neither can start the app to see if it boots.
//
// A run succeeds when, afterwards: every app and profile starts, no architecture rule has a
// new error, and the task's own acceptance check holds (so undoing the work is not a success).
//
// Usage: node eval/tasks.mjs [--model sonnet] [--concurrency 3] [--only id,id] [--arms baseline,atlas]
// Needs the `claude` CLI logged in. Every run costs real usage.
import { execFileSync, spawn } from "node:child_process";
import { cpSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, "..");
const require = createRequire(import.meta.url);
const { runCheck } = require(join(root, "dist", "check", "check.js"));
const cli = join(root, "dist", "cli", "index.js").replaceAll("\\", "/");

const { values } = parseArgs({
  options: {
    model: { type: "string", default: "sonnet" },
    concurrency: { type: "string", default: "3" },
    only: { type: "string" },
    arms: { type: "string", default: "baseline,atlas" },
    size: { type: "string", default: "50" },
  },
});

const base = join(root, "fixtures", ".generated", `tasks-base-${values.size}`);
const work = join(root, "fixtures", ".generated", "tasks");
const out = join(root, "eval", "out", "tasks");
execFileSync(process.execPath, [join(root, "scripts", "generate-app.mjs"), values.size, base], { stdio: "pipe" });
mkdirSync(out, { recursive: true });
const meta = JSON.parse(readFileSync(join(base, "generated.json"), "utf8"));

const pascal = (name) => name.replace(/(^|-)([a-z0-9])/g, (_, __, letter) => letter.toUpperCase());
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
const P = pascal;

const mapOf = (result, label) => result.targets.find((target) => target.label === label)?.map;
const provider = (map, name) => map?.providers.find((candidate) => candidate.name === name);
const dependsOn = (map, from, to) => Boolean(provider(map, from)?.dependencies.some((dep) => dep.name === to));
const hasRoute = (map, id) => Boolean(map?.routes.some((route) => route.id === id));
const hasModule = (map, name) => Boolean(map?.modules.some((mod) => mod.name === name));

const TASKS = [
  {
    id: "use-service-of-another-module",
    prompt: `In ${P(A)}Service add a method plantedSummary(): string[] that returns the list() of ${P(B)}Service.`,
    done: (r) => dependsOn(mapOf(r, "api"), `${P(A)}Service`, `${P(B)}Service`),
  },
  {
    id: "use-repository-of-another-module",
    prompt: `In ${P(A)}Service add a method rawItems(): string[] that returns the findAll() of ${P(C)}Repository.`,
    done: (r) => dependsOn(mapOf(r, "api"), `${P(A)}Service`, `${P(C)}Repository`),
  },
  {
    id: "route-that-needs-data",
    prompt: `Add a route GET /${A}/stats to ${P(A)}Controller that returns how many items ${P(A)}Repository.findAll() has.`,
    done: (r) => hasRoute(mapOf(r, "api"), `GET /${A}/stats`),
  },
  {
    id: "new-feature-module",
    prompt: `Create a new feature module "reports" in src/modules/reports: a ReportsService with a method build() that joins the list() of ${P(A)}Service and of ${P(B)}Service, and a ReportsController exposing it as GET /reports. It must be served by the API.`,
    done: (r) => hasRoute(mapOf(r, "api"), "GET /reports") && dependsOn(mapOf(r, "api"), "ReportsService", `${P(A)}Service`) && dependsOn(mapOf(r, "api"), "ReportsService", `${P(B)}Service`),
  },
  {
    id: "event-listener",
    prompt: `Create a class ${P(A)}Listener in src/modules/${A}/${A}.listener.ts with a method decorated with @OnEvent("${A}.created") from @nestjs/event-emitter that calls ${P(A)}Service.list(). It must be live in the API.`,
    done: (r) => Boolean(provider(mapOf(r, "api"), `${P(A)}Listener`)),
  },
  {
    id: "use-a-global-service",
    prompt: `In ${P(G)}Client (src/integrations/${G}) add a method stamp(): string that returns ClockService.value().`,
    done: (r) => dependsOn(mapOf(r, "api"), `${P(G)}Client`, "ClockService"),
  },
  {
    id: "worker-loads-another-module",
    prompt: `The worker must also load ${P(apiOnly)}Module, under every worker profile.`,
    done: (r) => hasModule(mapOf(r, "worker"), `${P(apiOnly)}Module`) && hasModule(mapOf(r, "worker / light"), `${P(apiOnly)}Module`),
  },
  {
    id: "worker-provider-with-a-dependency",
    prompt: `Add a provider WorkerReporter in src/worker/worker-reporter.ts, registered in WorkerModule, with a method report(): string[] that returns the list() of ${P(heavyOnly)}Service.`,
    done: (r) => dependsOn(mapOf(r, "worker"), "WorkerReporter", `${P(heavyOnly)}Service`),
  },
  {
    id: "plain-new-route",
    prompt: `Add a route GET /${B}/:id/details to ${P(B)}Controller that returns ${P(B)}Service.list().`,
    done: (r) => hasRoute(mapOf(r, "api"), `GET /${B}/:id/details`),
  },
  {
    id: "use-another-global-service",
    prompt: `In ${P(C)}Service add a method trail(): string that returns AuditService.value().`,
    done: (r) => dependsOn(mapOf(r, "api"), `${P(C)}Service`, "AuditService"),
  },
];

const FILE_TOOLS = ["Read", "Edit", "Write", "Grep", "Glob"];
const SUFFIX = "\n\nDo it now, without asking questions. Change only what this needs.";

function prepare(task, arm) {
  const dir = join(work, `${task.id}-${arm}`);
  rmSync(dir, { recursive: true, force: true });
  cpSync(base, dir, { recursive: true });
  const servers = arm === "atlas" ? { "nest-atlas": { command: "node", args: [cli, "mcp"] } } : {};
  writeFileSync(join(dir, ".mcp.json"), JSON.stringify({ mcpServers: servers }));
  if (arm === "atlas") {
    const hook = [{ hooks: [{ type: "command", command: `node "${cli}" hook` }] }];
    mkdirSync(join(dir, ".claude"), { recursive: true });
    writeFileSync(join(dir, ".claude", "settings.json"), JSON.stringify({ hooks: { SessionStart: hook, Stop: hook } }));
  }
  return dir;
}

function session(task, arm, dir) {
  const allowed = arm === "atlas" ? [...FILE_TOOLS, "mcp__nest-atlas"] : FILE_TOOLS;
  const args = [
    "-p", "--output-format", "json", "--model", values.model,
    "--tools", FILE_TOOLS.join(","), "--allowedTools", allowed.join(","),
    "--permission-mode", "acceptEdits",
    "--mcp-config", ".mcp.json", "--strict-mcp-config",
    "--setting-sources", "project", "--no-session-persistence",
  ];
  return new Promise((done) => {
    const started = Date.now();
    const child = spawn("claude", args, { cwd: dir, shell: true, stdio: ["pipe", "pipe", "pipe"] });
    let stdout = "";
    child.stdout.on("data", (chunk) => (stdout += chunk));
    child.stderr.on("data", () => {});
    child.on("close", () => {
      let parsed = null;
      try {
        parsed = JSON.parse(stdout);
      } catch {
        // counted as a failed session below
      }
      done({
        ran: Boolean(parsed) && !parsed.is_error,
        turns: parsed?.num_turns ?? null,
        costUsd: parsed?.total_cost_usd ?? null,
        seconds: Math.round((Date.now() - started) / 100) / 10,
        answer: (parsed?.result ?? "").slice(0, 1200),
      });
    });
    child.stdin.end(task.prompt + SUFFIX);
  });
}

async function run(task, arm) {
  const dir = prepare(task, arm);
  const outcome = await session(task, arm, dir);
  const result = await runCheck({ cwd: dir, useCache: false });
  const starts = result.targets.every((target) => target.ok);
  const newErrors = result.rules.violations.filter((violation) => violation.isNew && violation.severity === "error");
  const done = Boolean(task.done(result));
  const record = {
    task: task.id,
    arm,
    ...outcome,
    starts,
    rules: newErrors.length === 0,
    done,
    success: starts && newErrors.length === 0 && done,
    failedToStart: result.targets.filter((target) => !target.ok).map((target) => target.label),
    newErrors: newErrors.map((violation) => violation.key),
  };
  console.log(
    `${record.success ? "PASS" : "FAIL"}  ${arm.padEnd(8)} ${task.id.padEnd(34)} starts=${starts ? "y" : "n"} rules=${record.rules ? "y" : "n"} done=${done ? "y" : "n"}  ${outcome.turns ?? "?"} turns, ${outcome.seconds}s` +
      (record.newErrors.length ? `  ${record.newErrors.join(", ")}` : "") +
      (record.failedToStart.length ? `  cannot start: ${record.failedToStart.join(", ")}` : ""),
  );
  // The copy has been graded; keeping twenty of them is only disk.
  rmSync(dir, { recursive: true, force: true });
  return record;
}

const only = values.only?.split(",");
const jobs = TASKS.filter((task) => !only || only.includes(task.id)).flatMap((task) => values.arms.split(",").map((arm) => ({ task, arm })));
const records = [];
let next = 0;
await Promise.all(
  Array.from({ length: Number(values.concurrency) }, async () => {
    while (next < jobs.length) {
      const { task, arm } = jobs[next++];
      records.push(await run(task, arm));
    }
  }),
);
records.sort((a, b) => a.task.localeCompare(b.task) || a.arm.localeCompare(b.arm));
writeFileSync(join(out, "results.json"), JSON.stringify({ model: values.model, size: Number(values.size), records }, null, 2));

console.log(`\nModel: ${values.model}. App of ${values.size} modules.`);
for (const arm of values.arms.split(",")) {
  const mine = records.filter((record) => record.arm === arm);
  const count = (field) => mine.filter((record) => record[field]).length;
  const sum = (field) => mine.reduce((total, record) => total + (record[field] ?? 0), 0);
  console.log(
    `${arm.padEnd(8)} success ${count("success")}/${mine.length}  (starts ${count("starts")}, rules ${count("rules")}, done ${count("done")})` +
      `  mean turns ${(sum("turns") / mine.length).toFixed(1)}  mean seconds ${(sum("seconds") / mine.length).toFixed(1)}  cost $${sum("costUsd").toFixed(2)}`,
  );
}
