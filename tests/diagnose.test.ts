import { spawnSync } from "node:child_process";
import * as path from "node:path";
import { beforeAll, describe, expect, it } from "vitest";
import type { AppMap } from "../dist/index";
import { TOOLS } from "../dist/tools/index";
import { CLI, fixture, mapOf, providerNamed } from "./helpers";

const diagnose = (map: AppMap, args: Record<string, unknown> = {}) => {
  const tool = TOOLS.find((candidate) => candidate.name === "diagnose");
  if (!tool) throw new Error("diagnose tool is not registered");
  return tool.run(map, args);
};

describe("diagnose", () => {
  let basic: AppMap;
  let advanced: AppMap;
  beforeAll(async () => {
    [basic, advanced] = await Promise.all([mapOf("basic"), mapOf("advanced")]);
  });

  it("reports modules that import each other and providers that inject each other as problems", () => {
    const text = diagnose(advanced);
    expect(text).toMatch(/^PROBLEMS/);
    expect(text).toContain("Modules that import each other (1) [circular-modules]");
    expect(text).toMatch(/- (OwnersModule -> CatsModule -> OwnersModule|CatsModule -> OwnersModule -> CatsModule)/);
    expect(text).toContain("Providers that inject each other (1) [circular-injection]");
    expect(text).toContain("Why it matters:");
  });

  it("is quiet about what is fine and says which checks were clean", () => {
    const text = diagnose(basic);
    expect(text).not.toContain("PROBLEMS");
    expect(text).toContain("Checked and clean: circular-modules, circular-injection, duplicate-providers.");
  });

  it("lists routes opted out of the app-wide guard", () => {
    const text = diagnose(basic, { checks: ["unguarded-routes"] });
    expect(text).toContain("Routes opted out of the app-wide guard (1)");
    expect(text).toContain("- GET /users -> UsersController.list");
  });

  it("lists routes with no guard at all when the app has no app-wide guard", () => {
    const text = diagnose(advanced, { checks: ["unguarded-routes"] });
    expect(text).toContain("Routes with no guard at any level (1)");
    expect(text).toContain("- GET /cats -> CatsController.list");
  });

  it("shows what a request-scoped provider drags into request scope", () => {
    // Make OrdersService depend on RequestContext, as a constructor parameter would.
    const map = structuredClone(basic);
    const context = providerNamed(map, "RequestContext");
    providerNamed(map, "OrdersService").dependencies.push({
      id: context.id,
      name: context.name,
      moduleName: context.moduleName,
      via: "constructor",
      position: 3,
    });
    const text = diagnose(map, { checks: ["request-scope-spread"] });
    expect(text).toContain("RequestContext (OrdersModule) makes these request-scoped too: OrdersService, OrdersController");
  });

  it("flags a provider nothing injects, but not guards or the app-wide guard", () => {
    const text = diagnose(basic, { checks: ["unused-providers"] });
    expect(text).toContain("Providers nothing injects (1)");
    expect(text).toMatch(/- RequestContext in OrdersModule \(src\/orders\/request-context\.ts:\d+\)/);
    expect(text).not.toContain("AuthGuard");
    expect(text).not.toContain("RolesGuard");
  });

  it("flags a class registered in two modules", () => {
    const map = structuredClone(basic);
    const original = providerNamed(map, "UsersRepository");
    const orders = map.modules.find((mod) => mod.name === "OrdersModule");
    if (!orders) throw new Error("OrdersModule missing");
    map.providers.push({ ...original, id: "copy", moduleId: orders.id, moduleName: orders.name });
    const text = diagnose(map, { checks: ["duplicate-providers"] });
    expect(text).toContain("Same class registered in more than one module (1)");
    expect(text).toMatch(/UsersRepository \(src\/users\/users\.repository\.ts:\d+\) is in the providers of UsersModule, OrdersModule/);
  });

  it("runs only the checks asked for", () => {
    const text = diagnose(advanced, { checks: ["duplicate-providers"] });
    expect(text).toBe("No findings.\n\nChecked and clean: duplicate-providers.");
  });
});

describe("doctor", () => {
  const doctor = (cwd: string) => spawnSync(process.execPath, [CLI, "doctor", "--cwd", cwd], { encoding: "utf8" });

  it("confirms a healthy project step by step", () => {
    const result = doctor(fixture("basic"));
    expect(result.status).toBe(0);
    expect(result.stdout).toMatch(/\[ ok \] Runtime graph\s+NestJS 11\.\S+ on express: \d+ graph nodes, 5 routes/);
    expect(result.stdout).toMatch(/\[ ok \] Source reading\s+\d+ files in src, 4 modules/);
    expect(result.stdout).toContain("[ ok ] TypeScript decorators");
    expect(result.stdout).toContain("nest-atlas can map this project");
  });

  it("warns, with what to do, when the app cannot be loaded but the source can be read", () => {
    const result = doctor(fixture("broken-import"));
    expect(result.status).toBe(0);
    expect(result.stdout).toMatch(/\[warn\] Runtime graph\s+could not load the app \(load-entry\): REQUIRED_SECRET is required/);
    expect(result.stdout).toContain("-> The app failed while its files were being imported.");
    expect(result.stdout).toMatch(/\[ ok \] Source reading/);
  });

  it("fails clearly outside a NestJS project", () => {
    const result = doctor(path.join(__dirname, ".."));
    expect(result.status).toBe(1);
    expect(result.stdout).toContain("[FAIL] Project");
    expect(result.stdout).toContain("nest-atlas cannot map this project yet");
  });
});
