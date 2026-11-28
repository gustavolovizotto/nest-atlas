import { z } from "zod";
import type { AppMap, AppModule, AppProvider } from "../model/app-map";
import {
  appWideEnhancers,
  at,
  declaredImports,
  defineTool,
  dependentsOf,
  engineNote,
  isDeclaredProvider,
  routeEnhancers,
} from "./shared";

/**
 * Structural checks over the map. Each finding states a fact about the wiring and why it
 * matters; none of them is a verdict, because only the team knows what is intentional.
 */

const CHECKS = [
  "circular-modules",
  "circular-injection",
  "duplicate-providers",
  "request-scope-spread",
  "unused-providers",
  "unguarded-routes",
] as const;
type Check = (typeof CHECKS)[number];

interface Finding {
  check: Check;
  /** `problem`: likely to bite. `review`: legitimate in some designs, worth a look. */
  level: "problem" | "review";
  title: string;
  why: string;
  items: string[];
}

const MAX_ITEMS = 15;

/** Elementary cycles of a directed graph, each reported once, starting from its smallest node. */
function cycles<T>(nodes: T[], idOf: (node: T) => string, next: (node: T) => T[]): T[][] {
  const found: T[][] = [];
  const seen = new Set<string>();
  const walk = (start: T, node: T, path: T[]) => {
    for (const neighbor of next(node)) {
      const id = idOf(neighbor);
      if (id === idOf(start)) {
        const key = path.map(idOf).sort().join(">");
        if (!seen.has(key)) {
          seen.add(key);
          found.push([...path]);
        }
      } else if (id > idOf(start) && !path.some((visited) => idOf(visited) === id) && path.length < 8) {
        walk(start, neighbor, [...path, neighbor]);
      }
    }
  };
  for (const node of nodes) walk(node, node, [node]);
  return found;
}

const isOwn = (provider: AppProvider) => provider.origin === "app" && isDeclaredProvider(provider);

function circularModules(map: AppMap): Finding | null {
  const own = map.modules.filter((mod) => mod.origin === "app");
  const found = cycles<AppModule>(
    own,
    (mod) => mod.id,
    (mod) => declaredImports(map, mod).filter((imported) => imported.origin === "app"),
  );
  if (found.length === 0) return null;
  return {
    check: "circular-modules",
    level: "problem",
    title: "Modules that import each other",
    why: "Circular imports need forwardRef() on every side, make load order fragile and usually mean two modules share a responsibility. Moving the shared part to a third module, or replacing one direction with an event, removes the cycle.",
    items: found.map((cycle) => [...cycle, cycle[0]].map((mod) => mod?.name).join(" -> ")),
  };
}

function circularInjection(map: AppMap): Finding | null {
  const byId = new Map(map.providers.map((provider) => [provider.id, provider]));
  const own = map.providers.filter(isOwn);
  const found = cycles<AppProvider>(
    own,
    (provider) => provider.id,
    (provider) =>
      provider.dependencies
        .map((dep) => byId.get(dep.id))
        .filter((dep): dep is AppProvider => Boolean(dep) && isOwn(dep as AppProvider)),
  );
  if (found.length === 0) return null;
  return {
    check: "circular-injection",
    level: "problem",
    title: "Providers that inject each other",
    why: "Each side needs @Inject(forwardRef(() => X)), and one of them receives the other before it is fully constructed. It usually means the two classes should be one, or that a third should own what both need.",
    items: found.map((cycle) => [...cycle, cycle[0]].map((provider) => provider?.name).join(" -> ")),
  };
}

function duplicateProviders(map: AppMap): Finding | null {
  const byClass = new Map<string, AppProvider[]>();
  for (const provider of map.providers.filter(isOwn)) {
    // Token providers (useValue/useFactory) have no file; same-named ones in two modules are a choice.
    if (!provider.file || provider.globalEnhancer) continue;
    const key = `${provider.file}#${provider.name}`;
    byClass.set(key, [...(byClass.get(key) ?? []), provider]);
  }
  const items = [...byClass.values()]
    .filter((group) => new Set(group.map((provider) => provider.moduleId)).size > 1)
    .map(
      (group) =>
        `${group[0]?.name} (${at(group[0]?.file ?? "", group[0]?.line)}) is in the providers of ` +
        [...new Set(group.map((provider) => provider.moduleName))].join(", "),
    );
  if (items.length === 0) return null;
  return {
    check: "duplicate-providers",
    level: "problem",
    title: "Same class registered in more than one module",
    why: "Each module gets its own instance, so state, caches and connections held by the class silently diverge. Register it in one module, export it, and import that module where it is needed.",
    items,
  };
}

function requestScopeSpread(map: AppMap): Finding | null {
  const roots = map.providers.filter((provider) => isOwn(provider) && provider.scope === "REQUEST");
  if (roots.length === 0) return null;
  const items: string[] = [];
  for (const root of roots) {
    const affected = new Map<string, AppProvider>();
    const queue = [root];
    for (let current = queue.shift(); current; current = queue.shift()) {
      for (const dependent of dependentsOf(map, current)) {
        if (dependent.id === root.id || affected.has(dependent.id)) continue;
        affected.set(dependent.id, dependent);
        queue.push(dependent);
      }
    }
    const names = [...new Set([...affected.values()].map((provider) => provider.name))];
    items.push(
      names.length > 0
        ? `${root.name} (${root.moduleName}) makes these request-scoped too: ${names.join(", ")}`
        : `${root.name} (${root.moduleName}): nothing depends on it`,
    );
  }
  return {
    check: "request-scope-spread",
    level: "review",
    title: "Request-scoped providers and what they pull along",
    why: "Whatever injects a request-scoped provider becomes request-scoped itself, all the way up to the controller: those classes are rebuilt on every request, and none of them can be used from cron jobs, queue processors or event listeners.",
    items,
  };
}

function unusedProviders(map: AppMap): Finding | null {
  const handlerClasses = new Set(map.handlers.map((handler) => handler.className));
  // A class can be listed in `providers` and also be the app-wide guard or sit in a @UseGuards:
  // Nest then holds several nodes for it, and the plain one has no dependents.
  const attached = new Set([
    ...map.providers.flatMap((provider) => provider.enhancers.map((e) => e.name)),
    ...map.providers.filter((provider) => provider.globalEnhancer || provider.enhancer).map((p) => p.name),
  ]);
  const items = map.providers
    .filter(isOwn)
    .filter(
      (provider) =>
        dependentsOf(map, provider).length === 0 &&
        !provider.globalEnhancer &&
        !provider.enhancer &&
        !attached.has(provider.name) &&
        !handlerClasses.has(provider.name),
    )
    .map(
      (provider) =>
        `${provider.name} in ${provider.moduleName}` +
        (provider.file ? ` (${at(provider.file, provider.line)})` : "") +
        (provider.exported ? ", exported" : ""),
    );
  if (items.length === 0) return null;
  return {
    check: "unused-providers",
    level: "review",
    title: "Providers nothing injects",
    why: "Either dead code, or reached in a way the graph cannot show: ModuleRef.get(), a lifecycle hook (onModuleInit) that makes the class work by merely existing, or a strategy registered by its constructor. Check before deleting.",
    items,
  };
}

function unguardedRoutes(map: AppMap): Finding | null {
  const appWideGuard = appWideEnhancers(map).some((enhancer) => enhancer.enhancer === "guard");
  const bootstrapGuard = (map.bootstrap?.globalGuards.length ?? 0) > 0;
  const isOpen = (decorators: { name: string }[]) =>
    decorators.some((decorator) => /^(Public|AllowAnonymous|SkipAuth|NoAuth|IsPublic)$/i.test(decorator.name));

  if (appWideGuard || bootstrapGuard) {
    const open = map.routes.filter((route) => isOpen(route.source?.decorators ?? []));
    if (open.length === 0) return null;
    return {
      check: "unguarded-routes",
      level: "review",
      title: "Routes opted out of the app-wide guard",
      why: "These carry a decorator that conventionally marks a route as public. Confirm each one is meant to be reachable without authentication.",
      items: open.map((route) => `${route.method} ${route.path} -> ${route.controller}.${route.handler}`),
    };
  }
  const bare = map.routes.filter(
    (route) => !routeEnhancers(map, route).some((enhancer) => enhancer.kind === "guard"),
  );
  if (bare.length === 0) return null;
  return {
    check: "unguarded-routes",
    level: "review",
    title: "Routes with no guard at any level",
    why: "No guard is registered app-wide, and these routes have none on the controller or the handler. If authentication is done elsewhere (a gateway, a middleware), this is expected.",
    items: bare.map((route) => `${route.method} ${route.path} -> ${route.controller}.${route.handler}`),
  };
}

const RUNNERS: Record<Check, (map: AppMap) => Finding | null> = {
  "circular-modules": circularModules,
  "circular-injection": circularInjection,
  "duplicate-providers": duplicateProviders,
  "request-scope-spread": requestScopeSpread,
  "unused-providers": unusedProviders,
  "unguarded-routes": unguardedRoutes,
};

function render(finding: Finding): string[] {
  const shown = finding.items.slice(0, MAX_ITEMS);
  const more = finding.items.length - shown.length;
  return [
    `${finding.title} (${finding.items.length}) [${finding.check}]`,
    ...shown.map((item) => `  - ${item}`),
    ...(more > 0 ? [`  ... and ${more} more`] : []),
    `  Why it matters: ${finding.why}`,
  ];
}

export const diagnose = defineTool({
  name: "diagnose",
  title: "Diagnose the app's structure",
  description:
    "Runs structural checks on the NestJS app: circular module imports, providers that inject each " +
    "other, a class registered in more than one module, request scope spreading through the " +
    "dependency chain, providers nothing injects, and routes without a guard. Each finding lists " +
    "the exact places and why it matters. Use it when reviewing the architecture, before a " +
    "refactor, or when Nest fails to start with a dependency error.",
  input: {
    checks: z
      .array(z.enum(CHECKS))
      .optional()
      .describe(`Run only these checks. Default: all (${CHECKS.join(", ")}).`),
  },
  run(map, { checks }) {
    const wanted = checks && checks.length > 0 ? checks : [...CHECKS];
    const findings = wanted
      .map((check) => RUNNERS[check](map))
      .filter((finding): finding is Finding => finding !== null);
    const clean = wanted.filter((check) => !findings.some((finding) => finding.check === check));

    const lines: string[] = [];
    const section = (title: string, level: Finding["level"]) => {
      const group = findings.filter((finding) => finding.level === level);
      if (group.length === 0) return;
      lines.push(title, "");
      for (const finding of group) lines.push(...render(finding), "");
    };
    section("PROBLEMS", "problem");
    section("WORTH A LOOK", "review");
    if (findings.length === 0) lines.push("No findings.", "");
    if (clean.length > 0) lines.push(`Checked and clean: ${clean.join(", ")}.`);
    lines.push(...engineNote(map));
    return lines.join("\n").trimEnd();
  },
});
