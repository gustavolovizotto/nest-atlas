import { execFileSync, spawnSync } from "node:child_process";
import * as path from "node:path";
import * as fs from "node:fs";
import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import { buildAppMap, type AppMap } from "../dist/index";
import {
  appModuleNames,
  CLI,
  fixture,
  FIXTURES,
  importNames,
  mapOf,
  moduleNamed,
  providerNamed,
} from "./helpers";

describe("basic app", () => {
  let map: AppMap;
  beforeAll(async () => {
    map = await mapOf("basic");
  });

  it("reports the project, Nest version and platform", () => {
    expect(map.project.name).toBe("fixture-basic");
    expect(map.project.nestVersion).toMatch(/^11\./);
    expect(map.project.platform).toBe("express");
    expect(map.engine.probe?.initError).toBeNull();
  });

  it("separates the app's modules from Nest's own", () => {
    expect(appModuleNames(map)).toEqual(["AppModule", "OrdersModule", "SharedModule", "UsersModule"]);
    expect(map.modules.some((mod) => mod.origin === "core")).toBe(true);
  });

  it("locates app classes by a path relative to the project", () => {
    expect(moduleNamed(map, "UsersModule").file).toBe("src/users/users.module.ts");
    expect(moduleNamed(map, "UsersModule").line).toBeGreaterThan(1);
    expect(providerNamed(map, "UsersService").file).toBe("src/users/users.service.ts");
  });

  it("records what each module imports and that a global module reaches everyone", () => {
    expect(importNames(map, "OrdersModule")).toContain("UsersModule");
    expect(importNames(map, "UsersModule")).not.toContain("OrdersModule");
    expect(moduleNamed(map, "SharedModule").global).toBe(true);
    expect(importNames(map, "UsersModule")).toContain("SharedModule");
  });

  it("knows which providers a module exports", () => {
    expect(providerNamed(map, "UsersService").exported).toBe(true);
    expect(providerNamed(map, "UsersRepository").exported).toBe(false);
  });

  it("lists a provider's dependencies in constructor order, including token injections", () => {
    const orders = providerNamed(map, "OrdersService");
    expect(orders.dependencies.map((dep) => [dep.position, dep.name, dep.moduleName])).toEqual([
      [0, "UsersService", "UsersModule"],
      [1, "ClockService", "SharedModule"],
      [2, "ORDERS_CONFIG", "OrdersModule"],
    ]);
    expect(orders.dependencies.every((dep) => dep.via === "constructor")).toBe(true);
  });

  it("lists every HTTP route with its controller and handler", () => {
    expect(map.routes.map((route) => `${route.method} ${route.path} -> ${route.controller}.${route.handler}`)).toEqual([
      "GET /orders -> OrdersController.list",
      "DELETE /orders/:id -> OrdersController.remove",
      "GET /users -> UsersController.list",
      "POST /users -> UsersController.create",
      "GET /users/:id -> UsersController.findOne",
    ]);
    expect(map.routes.every((route) => route.moduleName.endsWith("Module"))).toBe(true);
  });

  it("flags the app-wide guard and the guard attached to one handler", () => {
    const auth = providerNamed(map, "AuthGuard");
    expect(auth.globalEnhancer).toBe(true);
    expect(auth.enhancer).toBe("guard");
    expect(auth.token).toContain("APP_GUARD");
    expect(providerNamed(map, "OrdersController").enhancers).toContainEqual({
      name: "RolesGuard",
      kind: "guard",
      method: "remove",
    });
  });

  it("reports provider scope", () => {
    expect(providerNamed(map, "RequestContext").scope).toBe("REQUEST");
    expect(providerNamed(map, "UsersService").scope).toBe("DEFAULT");
  });
});

describe("app with circular modules and a dynamic module", () => {
  let map: AppMap;
  beforeAll(async () => {
    map = await mapOf("advanced");
  });

  it("maps the app without instantiating providers or running lifecycle hooks", () => {
    // ConnectionService throws from its constructor and from onModuleInit.
    expect(map.engine.probe?.initError).toBeNull();
    expect(providerNamed(map, "ConnectionService").exported).toBe(true);
  });

  it("keeps both directions of a circular import", () => {
    expect(importNames(map, "CatsModule")).toContain("OwnersModule");
    expect(importNames(map, "OwnersModule")).toContain("CatsModule");
  });

  it("keeps both directions of a circular injection", () => {
    expect(providerNamed(map, "CatsService").dependencies.map((dep) => dep.name)).toEqual([
      "OwnersService",
      "ConnectionService",
    ]);
    expect(providerNamed(map, "OwnersService").dependencies.map((dep) => dep.name)).toEqual(["CatsService"]);
  });

  it("marks dynamic modules and records module re-exports", () => {
    expect(moduleNamed(map, "DatabaseModule").dynamic).toBe(true);
    expect(moduleNamed(map, "CoreModule").reexports).toEqual(["DatabaseModule"]);
  });

  it("does not see what main.ts configures, such as versioning", () => {
    // CatsController declares version "2", but versioning only takes effect through
    // app.enableVersioning() in main.ts, which the probe never runs. Known limit of the
    // runtime engine; reading main.ts is the static engine's job.
    expect(map.routes).toHaveLength(1);
    expect(map.routes[0]).toMatchObject({ method: "GET", path: "/cats", version: null });
  });
});

describe("compiled build as the source", () => {
  beforeAll(() => {
    const tsc = path.join(FIXTURES, "node_modules", "typescript", "bin", "tsc");
    execFileSync(process.execPath, [tsc, "-p", fixture("basic")], { stdio: "pipe" });
  });

  it("maps the same app from dist as from source", async () => {
    const fromSource = await mapOf("basic", { loader: "ts-node" });
    const fromDist = await mapOf("basic", { loader: "dist" });
    expect(fromDist.engine.probe?.loader).toBe("dist");
    expect(appModuleNames(fromDist)).toEqual(appModuleNames(fromSource));
    expect(fromDist.routes.map((route) => route.id)).toEqual(fromSource.routes.map((route) => route.id));
    // Loaded from dist, but pointed at the source the developer edits.
    expect(providerNamed(fromDist, "UsersService").file).toBe("src/users/users.service.ts");
  });
});

describe("app that fails while being imported", () => {
  // A map stored by an earlier run with the env set would, correctly, be reused: start clean.
  beforeEach(() => fs.rmSync(path.join(fixture("broken-import"), ".nest-atlas"), { recursive: true, force: true }));

  it("maps it from the source alone and says why the app was not loaded", async () => {
    const result = await buildAppMap({ cwd: fixture("broken-import"), useCache: false });
    if (!result.ok) throw new Error("expected a source-only map");
    const { map } = result;
    expect(map.engine.probe).toBeNull();
    expect(map.engine.probeFailure).toEqual({ stage: "load-entry", message: "REQUIRED_SECRET is required" });
    expect(map.project.nestVersion).toMatch(/^11./);
    expect(appModuleNames(map)).toEqual(["AppModule"]);
    expect(map.routes.map((route) => route.id)).toEqual(["GET /health"]);
    expect(providerNamed(map, "HealthController").dependencies.map((dep) => dep.name)).toEqual(["HealthService"]);
  });

  it("does not store a source-only map, so the next call tries loading the app again", async () => {
    await buildAppMap({ cwd: fixture("broken-import"), useCache: false });
    const again = await buildAppMap({ cwd: fixture("broken-import") });
    expect(again.ok && again.fromCache).toBe(false);
  });

  it("maps it once the environment it needs is present", async () => {
    process.env.REQUIRED_SECRET = "set-for-test";
    try {
      const result = await buildAppMap({ cwd: fixture("broken-import"), useCache: false });
      expect(result.ok && result.map.engine.probe?.loader).toBe("ts-node");
    } finally {
      delete process.env.REQUIRED_SECRET;
    }
  });
});

describe("command line", () => {
  const run = (...args: string[]) =>
    spawnSync(process.execPath, [CLI, ...args], { encoding: "utf8" });

  it("prints a summary and exits 0", () => {
    const result = run("map", "--cwd", fixture("basic"), "--no-cache");
    expect(result.status).toBe(0);
    expect(result.stdout).toContain("fixture-basic: NestJS 11.");
    expect(result.stdout).toContain("Routes:    5 across 2 controllers");
    expect(result.stdout).toContain("guard: AuthGuard (AppModule)");
  });

  it("prints the whole map as JSON with --json", () => {
    const result = run("map", "--cwd", fixture("basic"), "--json");
    expect(result.status).toBe(0);
    expect(JSON.parse(result.stdout)).toMatchObject({ schemaVersion: 3, project: { name: "fixture-basic" } });
  });

  it("still prints a map, with a warning, when the app cannot be loaded", () => {
    const result = run("map", "--cwd", fixture("broken-import"), "--no-cache");
    expect(result.status).toBe(0);
    expect(result.stdout).toContain("Mapped from source only");
    expect(result.stdout).toContain("Warning: REQUIRED_SECRET is required");
    expect(result.stdout).toContain("Routes:    1 across 1 controllers");
  });

  it("says so when the directory is not a NestJS project", () => {
    const result = run("map", "--cwd", path.join(__dirname, ".."));
    expect(result.status).toBe(1);
    expect(result.stderr).toContain("@nestjs/core is not installed");
  });
});
