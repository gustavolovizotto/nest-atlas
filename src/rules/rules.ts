import { z } from "zod";
import type { AppMap, AppModule, AppProvider } from "../model/app-map";
import { globToRegExp, matchesAny, type Finding, type Rule } from "./engine";

/** The built-in rules. Options are validated here: a rule with bad options reports that, once. */

const isOwn = (provider: AppProvider) => provider.origin === "app" && provider.kind === "provider";
const ownModules = (map: AppMap) => map.modules.filter((mod) => mod.origin === "app");

/** Modules a module imports by declaration; falls back to every non-global import without source. */
function declaredImports(map: AppMap, mod: AppModule): AppModule[] {
  const byId = new Map(map.modules.map((candidate) => [candidate.id, candidate]));
  const visible = mod.imports.map((id) => byId.get(id)).filter((m): m is AppModule => Boolean(m));
  if (mod.declaredImports) {
    const declared = new Set(mod.declaredImports);
    return visible.filter((imported) => declared.has(imported.name));
  }
  return visible.filter((imported) => !imported.global && imported.origin !== "core");
}

const dependentsOf = (map: AppMap, provider: AppProvider) =>
  map.providers.filter((other) => other.dependencies.some((dep) => dep.id === provider.id));

/** Elementary cycles, each reported once and written starting from its alphabetically first node. */
function cycles<T>(nodes: T[], nameOf: (node: T) => string, idOf: (node: T) => string, next: (node: T) => T[]): T[][] {
  const found: T[][] = [];
  const seen = new Set<string>();
  const walk = (start: T, node: T, path: T[]) => {
    for (const neighbor of next(node)) {
      if (idOf(neighbor) === idOf(start)) {
        const key = path.map(idOf).sort().join(">");
        if (!seen.has(key)) {
          seen.add(key);
          found.push([...path]);
        }
      } else if (
        nameOf(neighbor) > nameOf(start) &&
        !path.some((visited) => idOf(visited) === idOf(neighbor)) &&
        path.length < 8
      ) {
        walk(start, neighbor, [...path, neighbor]);
      }
    }
  };
  for (const node of [...nodes].sort((a, b) => nameOf(a).localeCompare(nameOf(b)))) walk(node, node, [node]);
  return found;
}

const badOptions = (rule: string, problem: string): Finding[] => [
  { subject: "options", message: `The options of "${rule}" in atlas.config.json are not valid: ${problem}`, file: "atlas.config.json", line: null, fix: null },
];

const noCircularModules: Rule = {
  name: "no-circular-modules",
  defaultSeverity: "error",
  why: "Circular imports need forwardRef() on every side, make load order fragile and usually mean two modules share a responsibility.",
  run({ map }) {
    const own = ownModules(map);
    return cycles(own, (m) => m.name, (m) => m.id, (m) => declaredImports(map, m).filter((i) => i.origin === "app")).map(
      (cycle) => {
        const names = cycle.map((mod) => mod.name);
        return {
          subject: [...names].sort().join(","),
          message: `Modules import each other: ${[...names, names[0]].join(" -> ")}`,
          file: cycle[0]?.file ?? null,
          line: cycle[0]?.line ?? null,
          fix: "Move what both need into a third module, or replace one direction with an event.",
        };
      },
    );
  },
};

const noCircularInjection: Rule = {
  name: "no-circular-injection",
  defaultSeverity: "error",
  why: "Each side needs @Inject(forwardRef(() => X)), and one of them receives the other before it is fully constructed.",
  run({ map }) {
    const byId = new Map(map.providers.map((provider) => [provider.id, provider]));
    const own = map.providers.filter(isOwn);
    const next = (provider: AppProvider) =>
      provider.dependencies.map((dep) => byId.get(dep.id)).filter((dep): dep is AppProvider => Boolean(dep) && isOwn(dep as AppProvider));
    return cycles(own, (p) => p.name, (p) => p.id, next).map((cycle) => {
      const names = cycle.map((provider) => provider.name);
      return {
        subject: [...names].sort().join(","),
        message: `Providers inject each other: ${[...names, names[0]].join(" -> ")}`,
        file: cycle[0]?.file ?? null,
        line: cycle[0]?.line ?? null,
        fix: "Merge the two classes, or extract what both need into a third.",
      };
    });
  },
};

const noDuplicateProvider: Rule = {
  name: "no-duplicate-provider",
  defaultSeverity: "error",
  why: "Each module gets its own instance, so state, caches and connections held by the class silently diverge.",
  run({ map }) {
    const byClass = new Map<string, AppProvider[]>();
    for (const provider of map.providers.filter(isOwn)) {
      if (!provider.file || provider.globalEnhancer) continue;
      const key = `${provider.file}#${provider.name}`;
      byClass.set(key, [...(byClass.get(key) ?? []), provider]);
    }
    return [...byClass.values()]
      .filter((group) => new Set(group.map((provider) => provider.moduleId)).size > 1)
      .map((group) => {
        const first = group[0];
        const modules = [...new Set(group.map((provider) => provider.moduleName))].sort();
        return {
          subject: first?.name ?? "",
          message: `${first?.name} is registered in the providers of ${modules.join(" and ")}`,
          file: first?.file ?? null,
          line: first?.line ?? null,
          fix: `Keep it in one module, export it there, and import that module in the others.`,
        };
      });
  },
};

const handlersRegistered: Rule = {
  name: "handlers-registered",
  defaultSeverity: "error",
  why: "A queue consumer, event listener or scheduled job that no module registers is never instantiated: it compiles, passes lint and silently never runs.",
  runAcross({ maps }) {
    const registered = new Set(maps.flatMap(({ map }) => map.providers.map((provider) => provider.name)));
    const seen = new Set<string>();
    const findings: Finding[] = [];
    for (const { map } of maps) {
      for (const handler of map.handlers) {
        if (registered.has(handler.className) || seen.has(handler.className)) continue;
        seen.add(handler.className);
        findings.push({
          subject: handler.className,
          message: `${handler.className} handles ${handler.kind} "${handler.pattern}" but is in the providers of no module, in any app or profile`,
          file: handler.file,
          line: handler.line,
          fix: "Add it to the providers of the module that owns it, and make sure that module is imported by the app that should run it.",
        });
      }
    }
    return findings;
  },
};

const routesGuarded: Rule = {
  name: "routes-guarded",
  defaultSeverity: "off",
  why: "A route with no guard and no explicit public marker is open by omission: nobody decided it should be.",
  run({ map, config }) {
    const appWide =
      map.providers.some((provider) => provider.globalEnhancer && provider.enhancer === "guard") ||
      (map.bootstrap?.globalGuards.length ?? 0) > 0;
    if (appWide) return [];
    const publicMarkers = new Set(config.vocabulary.publicRoute.map((name) => name.toLowerCase()));
    const controllers = new Map(map.providers.map((provider) => [provider.id, provider]));
    return map.routes
      .filter((route) => {
        const controller = controllers.get(route.controllerId);
        const guarded = (controller?.enhancers ?? []).some(
          (enhancer) => enhancer.kind === "guard" && (enhancer.method === null || enhancer.method === route.handler),
        );
        const markedPublic = (route.source?.decorators ?? []).some((d) => publicMarkers.has(d.name.toLowerCase()));
        return !guarded && !markedPublic;
      })
      .map((route) => ({
        subject: route.id,
        message: `${route.method} ${route.path} (${route.controller}.${route.handler}) has no guard and is not marked public`,
        file: route.source?.file ?? null,
        line: route.source?.line ?? null,
        fix: `Add a guard, or mark it with @${config.vocabulary.publicRoute[0] ?? "Public"}() if it is meant to be open.`,
      }));
  },
};

const LayerImportsOptions = z.object({
  /** Layer -> layers it may import from. A layer may always import from itself. */
  allow: z.record(z.string(), z.array(z.string())),
});

const layerImports: Rule = {
  name: "layer-imports",
  defaultSeverity: "off",
  why: "Layers keep change local: when a lower layer starts importing an upper one, every change above can break below and the layers stop meaning anything.",
  run({ map, layers, options }) {
    const parsed = LayerImportsOptions.safeParse(options);
    if (!parsed.success) return badOptions("layer-imports", 'expected { "allow": { "<layer>": ["<layer>", ...] } }');
    const findings: Finding[] = [];
    for (const mod of ownModules(map)) {
      const from = layers.ofModule(mod);
      if (!from) continue;
      const allowed = new Set([from, ...(parsed.data.allow[from] ?? [])]);
      for (const imported of declaredImports(map, mod)) {
        const to = layers.ofModule(imported);
        if (!to || allowed.has(to)) continue;
        findings.push({
          subject: `${mod.name}>${imported.name}`,
          message: `${mod.name} (${from}) imports ${imported.name} (${to}); ${from} may import only from ${[...allowed].join(", ")}`,
          file: mod.file,
          line: mod.line,
          fix: `Invert the dependency (let ${to} depend on ${from}), or move what ${mod.name} needs into a layer it may import.`,
        });
      }
    }
    return findings;
  },
};

const ClassInjectsOptions = z.union([
  z.object({ from: z.string(), forbid: z.array(z.string()) }),
  z.array(z.object({ from: z.string(), forbid: z.array(z.string()) })),
]);

const classInjects: Rule = {
  name: "class-injects",
  defaultSeverity: "off",
  why: "Which kind of class may depend on which is the shape of the design: a controller reaching past its service, for instance, puts business rules in the HTTP layer.",
  run({ map, options }) {
    const parsed = ClassInjectsOptions.safeParse(options);
    if (!parsed.success) return badOptions("class-injects", 'expected { "from": "*Controller", "forbid": ["*Repository"] }');
    const constraints = Array.isArray(parsed.data) ? parsed.data : [parsed.data];
    const findings: Finding[] = [];
    for (const provider of map.providers.filter((candidate) => candidate.origin === "app")) {
      for (const constraint of constraints) {
        if (!globToRegExp(constraint.from).test(provider.name)) continue;
        for (const dependency of provider.dependencies) {
          if (!matchesAny(dependency.name, constraint.forbid)) continue;
          findings.push({
            subject: `${provider.name}>${dependency.name}`,
            message: `${provider.name} injects ${dependency.name}; classes matching ${constraint.from} may not inject ${constraint.forbid.join(", ")}`,
            file: provider.file,
            line: provider.line,
            fix: `Go through a class that is allowed to use ${dependency.name}.`,
          });
        }
      }
    }
    return findings;
  },
};

const NotVisibleOptions = z.array(z.object({ provider: z.string(), outside: z.string() }));

const notVisible: Rule = {
  name: "not-visible",
  defaultSeverity: "off",
  why: "Some classes are safe only behind their module's own rules. Once exported or injected elsewhere, every caller has to know those rules.",
  run({ map, options }) {
    const parsed = NotVisibleOptions.safeParse(options);
    if (!parsed.success) return badOptions("not-visible", 'expected [{ "provider": "LedgerWriter", "outside": "BillingModule" }]');
    const findings: Finding[] = [];
    for (const constraint of parsed.data) {
      for (const provider of map.providers.filter((p) => isOwn(p) && globToRegExp(constraint.provider).test(p.name))) {
        if (provider.moduleName !== constraint.outside) {
          findings.push({
            subject: `${provider.name}@${provider.moduleName}`,
            message: `${provider.name} is registered in ${provider.moduleName}; it must exist only in ${constraint.outside}`,
            file: provider.file,
            line: provider.line,
            fix: `Remove it from the providers of ${provider.moduleName}.`,
          });
          continue;
        }
        if (provider.exported) {
          findings.push({
            subject: `${provider.name}:exported`,
            message: `${provider.name} is exported by ${provider.moduleName}; it must not be reachable outside it`,
            file: provider.file,
            line: provider.line,
            fix: `Remove it from the exports of ${provider.moduleName} and expose an operation of the module instead.`,
          });
        }
        for (const dependent of dependentsOf(map, provider).filter((d) => d.moduleName !== constraint.outside)) {
          findings.push({
            subject: `${provider.name}<${dependent.name}`,
            message: `${dependent.name} (${dependent.moduleName}) injects ${provider.name}, which must stay inside ${constraint.outside}`,
            file: dependent.file,
            line: dependent.line,
            fix: `Call an exported service of ${constraint.outside} instead.`,
          });
        }
      }
    }
    return findings;
  },
};

const noUnusedExports: Rule = {
  name: "no-unused-exports",
  defaultSeverity: "off",
  why: "An export is a promise to other modules. One nobody uses widens the module's surface for nothing and hides what is really shared.",
  runAcross({ maps }) {
    const used = new Set<string>();
    const exported = new Map<string, AppProvider>();
    for (const { map } of maps) {
      for (const provider of map.providers.filter((p) => isOwn(p) && p.exported && !p.globalEnhancer)) {
        const key = `${provider.moduleName}.${provider.name}`;
        exported.set(key, provider);
        if (dependentsOf(map, provider).some((dependent) => dependent.moduleId !== provider.moduleId)) used.add(key);
      }
    }
    return [...exported.entries()]
      .filter(([key]) => !used.has(key))
      .map(([key, provider]) => ({
        subject: key,
        message: `${provider.name} is exported by ${provider.moduleName} but nothing outside the module injects it, in any app or profile`,
        file: provider.file,
        line: provider.line,
        fix: `Remove it from the exports of ${provider.moduleName}, unless it is resolved dynamically (ModuleRef) or used by code outside Nest.`,
      }));
  },
};

const RequestScopeOptions = z.object({ max: z.number().int().min(0) }).default({ max: 0 });

const requestScopeBudget: Rule = {
  name: "request-scope-budget",
  defaultSeverity: "off",
  why: "Whatever injects a request-scoped provider becomes request-scoped too, up to the controller: those classes are rebuilt on every request and cannot be used from jobs, queues or listeners.",
  run({ map, options }) {
    const parsed = RequestScopeOptions.safeParse(options ?? undefined);
    if (!parsed.success) return badOptions("request-scope-budget", 'expected { "max": <number> }');
    const findings: Finding[] = [];
    for (const root of map.providers.filter((provider) => isOwn(provider) && provider.scope === "REQUEST")) {
      const affected = new Map<string, AppProvider>();
      const queue = [root];
      for (let current = queue.shift(); current; current = queue.shift()) {
        for (const dependent of dependentsOf(map, current)) {
          if (dependent.id === root.id || affected.has(dependent.id)) continue;
          affected.set(dependent.id, dependent);
          queue.push(dependent);
        }
      }
      const names = [...new Set([...affected.values()].map((provider) => provider.name))].sort();
      if (names.length <= parsed.data.max) continue;
      findings.push({
        subject: root.name,
        message: `${root.name} is request-scoped and makes ${names.length} other classes request-scoped (limit ${parsed.data.max}): ${names.slice(0, 8).join(", ")}${names.length > 8 ? "..." : ""}`,
        file: root.file,
        line: root.line,
        fix: "Pass the per-request data as an argument, or read it from AsyncLocalStorage, instead of injecting a request-scoped class.",
      });
    }
    return findings;
  },
};

export const RULES: Rule[] = [
  noCircularModules,
  noCircularInjection,
  noDuplicateProvider,
  handlersRegistered,
  layerImports,
  classInjects,
  notVisible,
  routesGuarded,
  noUnusedExports,
  requestScopeBudget,
];
