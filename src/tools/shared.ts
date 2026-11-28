import { z } from "zod";
import type { AppMap, AppModule, AppProvider, AppRoute } from "../model/app-map";

/**
 * A tool answers one question about the app, reading only the AppMap.
 * `run` returns plain text: it is what the agent reads, so every line has to earn its tokens.
 */
export interface Tool {
  name: string;
  title: string;
  description: string;
  input: z.ZodRawShape;
  run(map: AppMap, args: unknown): string;
}

export function defineTool<Shape extends z.ZodRawShape>(tool: {
  name: string;
  title: string;
  description: string;
  input: Shape;
  run(map: AppMap, args: z.infer<z.ZodObject<Shape>>): string;
}): Tool {
  const schema = z.object(tool.input);
  return { ...tool, run: (map, args) => tool.run(map, schema.parse(args ?? {})) };
}

/** Where a module or provider lives, in the shortest useful form. */
export function where(item: { origin: string; file: string | null; package: string | null }): string {
  if (item.origin === "app") return item.file ?? "file unknown";
  if (item.origin === "core") return "NestJS core";
  return item.package ?? "library";
}

const normalize = (name: string) => name.trim().toLowerCase();
const withoutSuffix = (name: string) => normalize(name).replace(/module$/, "");

/** Modules matching a name, tolerant of case and of a missing "Module" suffix. App code wins over libraries. */
export function matchModules(map: AppMap, name: string): AppModule[] {
  const wanted = withoutSuffix(name);
  const matches = map.modules.filter((mod) => withoutSuffix(mod.name) === wanted);
  const own = matches.filter((mod) => mod.origin === "app");
  return own.length > 0 ? own : matches;
}

export function suggest(candidates: string[], query: string, max = 5): string[] {
  const wanted = withoutSuffix(query);
  if (!wanted) return [];
  const unique = [...new Set(candidates)];
  const starts = unique.filter((name) => normalize(name).startsWith(wanted));
  const contains = unique.filter((name) => !starts.includes(name) && normalize(name).includes(wanted));
  return [...starts, ...contains].slice(0, max);
}

export const moduleIndex = (map: AppMap) => new Map(map.modules.map((mod) => [mod.id, mod]));

/** Modules a module imports by declaration. Global and core modules reach everyone, so they are left out. */
export function declaredImports(map: AppMap, mod: AppModule): AppModule[] {
  const byId = moduleIndex(map);
  return mod.imports
    .map((id) => byId.get(id))
    .filter((imported): imported is AppModule => Boolean(imported))
    .filter((imported) => !imported.global && imported.origin !== "core");
}

export const globalModules = (map: AppMap) =>
  map.modules.filter((mod) => mod.global && mod.origin !== "core");

export const importersOf = (map: AppMap, mod: AppModule) =>
  map.modules.filter((other) => other.id !== mod.id && other.imports.includes(mod.id));

/**
 * What the module's author declared in `providers`. Leaves out two things Nest adds on its own:
 * its internal providers present in every module (ModuleRef and friends), and the "injectable"
 * copies it registers for classes used through @UseGuards/@UsePipes/@UseInterceptors/@UseFilters.
 */
export const isDeclaredProvider = (provider: AppProvider) =>
  provider.kind === "provider" && provider.origin !== "core";

export const providersOf = (map: AppMap, mod: AppModule) =>
  map.providers.filter((provider) => provider.moduleId === mod.id && isDeclaredProvider(provider));

export const controllersOf = (map: AppMap, mod: AppModule) =>
  map.providers.filter((provider) => provider.moduleId === mod.id && provider.kind === "controller");

export const routesOf = (map: AppMap, controller: AppProvider) =>
  map.routes.filter((route) => route.controllerId === controller.id);

export const dependentsOf = (map: AppMap, provider: AppProvider) =>
  map.providers.filter((other) => other.dependencies.some((dep) => dep.id === provider.id));

export const appWideEnhancers = (map: AppMap) => map.providers.filter((p) => p.globalEnhancer);

/** Enhancers declared on the controller class or on the route's own handler. */
export function routeEnhancers(map: AppMap, route: AppRoute): { name: string; kind: string }[] {
  const controller = map.providers.find((provider) => provider.id === route.controllerId);
  if (!controller) return [];
  return controller.enhancers
    .filter((enhancer) => enhancer.method === null || enhancer.method === route.handler)
    .map(({ name, kind }) => ({ name, kind }));
}

export function plural(count: number, singular: string, pluralForm = `${singular}s`): string {
  return `${count} ${count === 1 ? singular : pluralForm}`;
}

export function list(names: string[], empty = "none"): string {
  return names.length > 0 ? names.join(", ") : empty;
}

/** What the runtime engine cannot see. Stated in answers so the agent does not over-trust them. */
export const MAIN_TS_NOTE =
  "Not visible here: anything set up in main.ts (global prefix, versioning, app.useGlobalPipes/Guards/Filters).";
