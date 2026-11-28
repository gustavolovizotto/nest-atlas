import * as path from "node:path";
// The suite exercises the compiled package: the probe child only exists as dist/probe/probe-child.js.
import { buildAppMap, type AppMap, type BuildMapResult } from "../dist/index";

export const FIXTURES = path.join(__dirname, "..", "fixtures");
export const CLI = path.join(__dirname, "..", "dist", "cli", "index.js");

export const fixture = (name: string) => path.join(FIXTURES, name);

export async function mapOf(
  name: string,
  options: { loader?: "ts-node" | "dist" } = {},
): Promise<AppMap> {
  const result: BuildMapResult = await buildAppMap({
    cwd: fixture(name),
    useCache: false,
    ...options,
  });
  if (!result.ok) {
    throw new Error(`fixture ${name} failed at ${result.failure.stage}: ${result.failure.message}`);
  }
  return result.map;
}

export const appModuleNames = (map: AppMap) =>
  map.modules.filter((mod) => mod.origin === "app").map((mod) => mod.name);

export const moduleNamed = (map: AppMap, name: string) => {
  const found = map.modules.find((mod) => mod.name === name);
  if (!found) throw new Error(`module ${name} not in map`);
  return found;
};

export const providerNamed = (map: AppMap, name: string) => {
  const found = map.providers.find((provider) => provider.name === name);
  if (!found) throw new Error(`provider ${name} not in map`);
  return found;
};

export const importNames = (map: AppMap, moduleName: string) => {
  const byId = new Map(map.modules.map((mod) => [mod.id, mod.name]));
  return moduleNamed(map, moduleName).imports.map((id) => byId.get(id));
};
