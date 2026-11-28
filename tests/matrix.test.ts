import * as fs from "node:fs";
import * as path from "node:path";
import { beforeAll, describe, expect, it } from "vitest";
import { buildAppMap, type AppMap } from "../dist/index";
import { appModuleNames, fixture, mapOf, providerNamed } from "./helpers";

/**
 * The same app (fixtures/basic) installed against other NestJS majors and another HTTP platform.
 * Each directory under fixtures-matrix has its own node_modules, so nothing leaks between them.
 */
const MATRIX = path.join(__dirname, "..", "fixtures-matrix");
const CASES = [
  { dir: "nest10", version: /^10\./, platform: "express" },
  { dir: "nest12", version: /^12\./, platform: "express" },
  { dir: "fastify", version: /^11\./, platform: "fastify" },
];

/** What must not depend on the NestJS version or the platform. */
function fingerprint(map: AppMap) {
  return {
    modules: appModuleNames(map),
    routes: map.routes.map((route) => `${route.id} -> ${route.controller}.${route.handler}`).sort(),
    exported: map.providers.filter((p) => p.origin === "app" && p.exported).map((p) => p.name).sort(),
    ordersService: providerNamed(map, "OrdersService").dependencies.map((dep) => `${dep.position}:${dep.name}`),
    appWide: map.providers.filter((p) => p.globalEnhancer).map((p) => `${p.enhancer}:${p.name}`),
    attached: providerNamed(map, "OrdersController").enhancers,
    scope: providerNamed(map, "RequestContext").scope,
    globalModules: map.modules.filter((m) => m.global && m.origin === "app").map((m) => m.name),
  };
}

describe("compatibility matrix", () => {
  let reference: ReturnType<typeof fingerprint>;
  beforeAll(async () => {
    reference = fingerprint(await mapOf("basic"));
    for (const { dir } of CASES) {
      const target = path.join(MATRIX, dir, "src");
      fs.rmSync(target, { recursive: true, force: true });
      fs.cpSync(path.join(fixture("basic"), "src"), target, { recursive: true });
    }
  });

  it.each(CASES)("$dir: Nest reports the same app as on NestJS 11 with Express", async ({ dir, version, platform }) => {
    const cwd = path.join(MATRIX, dir);
    if (!fs.existsSync(path.join(cwd, "node_modules"))) {
      throw new Error(`${dir} is not installed. Run: npm run fixtures:install`);
    }
    const result = await buildAppMap({ cwd, useCache: false });
    if (!result.ok) throw new Error(`${dir} failed at ${result.failure.stage}: ${result.failure.message}`);
    const { map } = result;

    // The runtime engine must have answered: a silent fall back to source-only would hide a break.
    expect(map.engine.probeFailure).toBeNull();
    expect(map.engine.probe?.initError).toBeNull();
    expect(map.project.nestVersion).toMatch(version);
    expect(map.project.platform).toBe(platform);
    expect(fingerprint(map)).toEqual(reference);
  });
});
