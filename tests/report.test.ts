import { spawnSync } from "node:child_process";
import * as fs from "node:fs";
import * as path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { runCheck } from "../dist/check/check";
import { buildReportData, summarizeFacts, type ReportData } from "../dist/report/metrics";
import { AnalysisError, renderReport, validateAnalysis } from "../dist/report/report";
import { CLI, fixture, FIXTURES } from "./helpers";

describe("report facts", () => {
  let data: ReportData;
  beforeAll(async () => {
    data = buildReportData(await runCheck({ cwd: fixture("multi") }), "9.9.9", new Date("2026-11-28T12:00:00Z"));
  });
  const api = () => data.targets.find((target) => target.label === "api");

  it("counts, per app, what was mapped", () => {
    expect(api()?.counts).toEqual({ modules: 5, providers: 6, controllers: 2, routes: 2, entities: 0, handlers: 3 });
    expect(data.targets.map((target) => [target.label, target.ok])).toEqual([
      ["api", true],
      ["worker", true],
      ["worker / priority", true],
      ["worker / batch", false],
    ]);
    expect(data.passed).toBe(false);
  });

  it("measures how coupled each module is, from the declared imports", () => {
    const metric = (name: string) => api()?.modules.find((mod) => mod.name === name);
    expect(metric("CatalogModule")).toMatchObject({ layer: "domain", fanIn: 2, fanOut: 0, instability: 0, providers: 2, exported: 1, routes: 1 });
    expect(metric("OrdersModule")).toMatchObject({ fanIn: 2, fanOut: 1, instability: 0.33 });
    expect(metric("AppModule")).toMatchObject({ layer: null, fanIn: 0, fanOut: 4, instability: 1 });
    expect(metric("ClockModule")).toMatchObject({ layer: "shared", global: true });
    expect(api()?.edges).toContainEqual({ from: "BillingModule", to: "OrdersModule", cycle: false, violation: false });
  });

  it("reports route protection without calling an unguarded route guarded", () => {
    expect(api()?.routes).toEqual({ total: 2, guarded: 0, markedPublic: 0, open: 2, appWideGuard: false });
  });

  it("keeps the failure and its explanation for an app that cannot start", () => {
    const batch = data.targets.find((target) => target.label === "worker / batch");
    expect(batch?.failure?.explanation).toContain("ExportService is provided by ReportsModule");
  });

  it("flags the edges that are part of a cycle", async () => {
    const advanced = buildReportData(await runCheck({ cwd: fixture("advanced") }), "9.9.9");
    const edges = advanced.targets[0]?.edges.filter((edge) => edge.cycle).map((edge) => `${edge.from}>${edge.to}`).sort();
    expect(edges).toEqual(["CatsModule>OwnersModule", "OwnersModule>CatsModule"]);
  });

  it("summarizes the facts for an agent: totals and extremes, by name", () => {
    const facts = summarizeFacts(data) as {
      violationsByRule: Record<string, { error: number; warn: number; new: number }>;
      violations: { key: string }[];
      targets: { label: string; starts: boolean; mostDependedOn: { module: string; fanIn: number }[] }[];
    };
    expect(facts.violationsByRule["handlers-registered"]).toEqual({ error: 1, warn: 0, new: 1 });
    expect(facts.violations.map((violation) => violation.key)).toContain("handlers-registered|AuditConsumer");
    expect(facts.targets[0]?.mostDependedOn[0]).toMatchObject({ module: "CatalogModule", fanIn: 2 });
    expect(JSON.stringify(facts).length).toBeLessThan(12_000);
  });
});

describe("report page", () => {
  const data = (): ReportData => ({
    tool: { name: "nest-atlas", version: "9.9.9" },
    project: "demo</script><script>alert(1)</script>",
    generatedAt: "2026-11-28T12:00:00.000Z",
    passed: true,
    configFile: false,
    layers: [],
    targets: [],
    violations: [],
    clean: [],
    resolved: [],
    analysis: null,
  });

  it("embeds the data in the fixed template, and nothing in the data can close the script element", () => {
    const html = renderReport(data());
    expect(html).not.toContain("/*__NEST_ATLAS_DATA__*/null");
    expect(html).toContain('"version":"9.9.9"');
    expect(html).not.toContain("</script><script>alert(1)");
    expect(html).toContain("demo\\u003c/script>");
  });

  it("is self-contained: no stylesheet, script or image is fetched", () => {
    const html = renderReport(data());
    expect(html).not.toMatch(/<link\b|<script[^>]+src=|<img\b|@import|url\(/i);
    expect(html).not.toMatch(/https?:\/\/(?!www\.w3\.org\/2000\/svg)/);
  });
});

describe("written review", () => {
  let data: ReportData;
  beforeAll(async () => {
    data = buildReportData(await runCheck({ cwd: fixture("multi") }), "9.9.9");
  });
  const valid = () => ({
    summary: "The API is cleanly layered; one worker profile cannot start.",
    strengths: [{ title: "No circular imports", detail: "The module graph has no cycle.", refs: ["no-circular-modules"] }],
    weaknesses: [
      { title: "A consumer never runs", detail: "AuditConsumer is registered nowhere.", impact: "high", refs: ["handlers-registered|AuditConsumer"] },
      { title: "Batch worker is broken", detail: "It cannot resolve ExportService.", impact: "high", refs: ["worker / batch", "WorkerModule"] },
    ],
    plan: [{ step: "Register AuditConsumer", why: "It handles a queue and is never instantiated.", refs: ["handlers-registered"] }],
  });

  it("accepts a review whose every point cites something in the report", () => {
    expect(validateAnalysis(valid(), data).weaknesses).toHaveLength(2);
  });

  it("rejects a point that cites nothing real, naming the bad reference", () => {
    const review = valid();
    review.weaknesses[0]!.refs = ["tight coupling in general"];
    review.plan[0]!.refs = ["PaymentsModule"];
    expect(() => validateAnalysis(review, data)).toThrow(AnalysisError);
    expect(() => validateAnalysis(review, data)).toThrow(/weaknesses\[0\]: "tight coupling in general"[\s\S]*plan\[0\]: "PaymentsModule"/);
  });

  it("rejects a point with no reference at all, and fields it does not know", () => {
    const noRefs = valid();
    noRefs.strengths[0]!.refs = [];
    expect(() => validateAnalysis(noRefs, data)).toThrow(/strengths\.0\.refs/);
    expect(() => validateAnalysis({ ...valid(), score: 7.2 }, data)).toThrow(/expected shape/);
  });
});

describe("report command", () => {
  const COPY = path.join(FIXTURES, ".tmp-report-cli");
  const run = (...args: string[]) => spawnSync(process.execPath, [CLI, "report", "--cwd", COPY, ...args], { encoding: "utf8" });
  beforeAll(() => {
    fs.rmSync(COPY, { recursive: true, force: true });
    fs.cpSync(fixture("multi"), COPY, { recursive: true, filter: (source) => path.basename(source) !== ".nest-atlas" });
  });
  afterAll(() => fs.rmSync(COPY, { recursive: true, force: true }));

  it("writes one HTML file and says what is in it", () => {
    const result = run();
    expect(result.status).toBe(0);
    expect(result.stdout).toContain("3 of 4 apps start, 3 new and 0 known violations.");
    const html = fs.readFileSync(path.join(COPY, "atlas-report.html"), "utf8");
    expect(html).toContain("handlers-registered|AuditConsumer");
    expect(html).toContain("<!doctype html>");
  });

  it("prints the facts as JSON with --facts and writes nothing", () => {
    fs.rmSync(path.join(COPY, "atlas-report.html"), { force: true });
    const facts = JSON.parse(run("--facts").stdout) as { project: string; passed: boolean };
    expect(facts).toMatchObject({ project: "fixture-multi", passed: false });
    expect(fs.existsSync(path.join(COPY, "atlas-report.html"))).toBe(false);
  });

  it("includes a valid review and refuses an invalid one without writing the report", () => {
    const file = path.join(COPY, "review.json");
    fs.writeFileSync(file, JSON.stringify({ summary: "ok", strengths: [], weaknesses: [], plan: [{ step: "x", why: "y", refs: ["routes-guarded"] }] }));
    const good = run("--analysis", "review.json", "--out", "out/with-review.html");
    expect(good.stdout).toContain("with a written review.");
    expect(fs.readFileSync(path.join(COPY, "out", "with-review.html"), "utf8")).toContain('"step":"x"');

    fs.writeFileSync(file, JSON.stringify({ summary: "ok", strengths: [], weaknesses: [], plan: [{ step: "x", why: "y", refs: ["made-up"] }] }));
    const bad = run("--analysis", "review.json", "--out", "out/bad.html");
    expect(bad.status).toBe(1);
    expect(bad.stderr).toContain('plan[0]: "made-up"');
    expect(fs.existsSync(path.join(COPY, "out", "bad.html"))).toBe(false);
  });
});
