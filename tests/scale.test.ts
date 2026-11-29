import { execFileSync } from "node:child_process";
import * as fs from "node:fs";
import * as path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { runCheck } from "../dist/check/check";
import { renderCheck } from "../dist/check/render";
import { buildAppMap } from "../dist/index";
import { TOOLS } from "../dist/tools/index";
import { FIXTURES } from "./helpers";

/** A generated app of 150 modules: what a mid-sized production codebase looks like to the tool. */
const APP = path.join(FIXTURES, ".tmp-scale-150");
const GENERATOR = path.join(__dirname, "..", "scripts", "generate-app.mjs");

describe("a 150-module app", () => {
  beforeAll(() => {
    execFileSync(process.execPath, [GENERATOR, "150", APP], { stdio: "pipe" });
  });
  afterAll(() => fs.rmSync(APP, { recursive: true, force: true }));

  it("is checked, across three apps and profiles, well inside the time a person will wait", async () => {
    const started = Date.now();
    const result = await runCheck({ cwd: APP, useCache: false });
    const elapsed = Date.now() - started;

    expect(result.targets.map((outcome) => [outcome.label, outcome.ok])).toEqual([
      ["api", true],
      ["worker", true],
      ["worker / light", true],
    ]);
    expect(result.targets[0]?.map?.modules.filter((mod) => mod.origin === "app")).toHaveLength(149);
    expect(result.rules.violations).toEqual([]);
    expect(result.passed).toBe(true);
    // Measured around 2.6 s on a laptop; the bound is loose so that a slow CI runner passes
    // and an accidental quadratic step does not.
    expect(elapsed).toBeLessThan(30_000);
    expect(renderCheck(result).length).toBeLessThan(400);
  });

  it("is summarized by layers and hubs instead of listing every module", async () => {
    const result = await buildAppMap({ cwd: APP });
    if (!result.ok) throw new Error("expected the generated app to map");
    const overview = TOOLS.find((tool) => tool.name === "overview");
    const text = overview?.run(result.map, {}, { root: APP, notes: [], config: result.config, targets: ["api", "worker", "worker / light"] }) ?? "";
    expect(text).toContain("149 app modules");
    expect(text).toContain("Modules by layer:");
    expect(text).toContain("- domain: 130 modules");
    expect(text).toContain("Most imported modules");
    expect(text).not.toContain("Domain077Module (");
    expect(text.length).toBeLessThan(2500);

    const list = TOOLS.find((tool) => tool.name === "list");
    const page = list?.run(result.map, { what: "modules", limit: 10 }) ?? "";
    expect(page).toContain("149 modules, showing 1-10:");
    expect(page.length).toBeLessThan(2500);
  });

  it("stops being clean the moment a defect is planted", async () => {
    const controller = path.join(APP, "src", "modules", "domain-010", "domain-010.controller.ts");
    fs.writeFileSync(
      controller,
      fs
        .readFileSync(controller, "utf8")
        .replace("import { Domain010Service }", 'import { Domain010Repository } from "./domain-010.repository";\nimport { Domain010Service }')
        .replace("constructor(private readonly service: Domain010Service) {}", "constructor(private readonly service: Domain010Service, private readonly repository: Domain010Repository) {}"),
    );
    const result = await runCheck({ cwd: APP });
    expect(result.passed).toBe(false);
    expect(result.rules.violations.map((violation) => violation.key)).toEqual(["class-injects|Domain010Controller>Domain010Repository"]);
  });
});
