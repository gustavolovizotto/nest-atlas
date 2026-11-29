import type { CheckResult } from "../check/check";
import type { AppMap, AppModule } from "../model/app-map";
import { buildLayers, type Violation } from "../rules/engine";

/**
 * The facts of a report: numbers computed from the maps and the rules, nothing interpreted.
 * The HTML report shows them; the review skill reads them and may only make claims that
 * point back at one of them.
 */

export interface ModuleMetric {
  name: string;
  file: string | null;
  line: number | null;
  layer: string | null;
  global: boolean;
  /** App modules that import this one. */
  fanIn: number;
  /** App modules this one imports. */
  fanOut: number;
  /** fanOut / (fanIn + fanOut): 0 is depended on by many and depends on none, 1 the opposite. */
  instability: number | null;
  providers: number;
  exported: number;
  routes: number;
  violations: number;
}

export interface GraphEdge {
  from: string;
  to: string;
  /** Part of a circular import. */
  cycle: boolean;
  /** Reported by the layer-imports rule. */
  violation: boolean;
}

export interface TargetReport {
  label: string;
  app: string;
  profile: string;
  ok: boolean;
  failure: { message: string; explanation: string | null } | null;
  elapsedMs: number;
  counts: { modules: number; providers: number; controllers: number; routes: number; entities: number; handlers: number };
  routes: { total: number; guarded: number; markedPublic: number; open: number; appWideGuard: boolean };
  modules: ModuleMetric[];
  edges: GraphEdge[];
}

export interface ReportData {
  tool: { name: string; version: string };
  project: string;
  generatedAt: string;
  passed: boolean;
  configFile: boolean;
  layers: string[];
  targets: TargetReport[];
  violations: Violation[];
  clean: string[];
  resolved: string[];
  /** Filled by the review skill; null in a report generated without it. */
  analysis: unknown;
}

function declaredImports(map: AppMap, mod: AppModule): AppModule[] {
  const byId = new Map(map.modules.map((candidate) => [candidate.id, candidate]));
  const visible = mod.imports.map((id) => byId.get(id)).filter((m): m is AppModule => Boolean(m));
  if (mod.declaredImports) {
    const declared = new Set(mod.declaredImports);
    return visible.filter((imported) => declared.has(imported.name));
  }
  return visible.filter((imported) => !imported.global && imported.origin !== "core");
}

function targetReport(
  outcome: CheckResult["targets"][number],
  result: CheckResult,
  layerOf: (mod: AppModule) => string | null,
): TargetReport {
  const base = {
    label: outcome.label,
    app: outcome.target.app,
    profile: outcome.target.profile,
    ok: outcome.ok,
    failure: outcome.failure,
    elapsedMs: outcome.elapsedMs,
  };
  const map = outcome.map;
  if (!map) {
    return {
      ...base,
      counts: { modules: 0, providers: 0, controllers: 0, routes: 0, entities: 0, handlers: 0 },
      routes: { total: 0, guarded: 0, markedPublic: 0, open: 0, appWideGuard: false },
      modules: [],
      edges: [],
    };
  }

  const own = map.modules.filter((mod) => mod.origin === "app");
  const ownNames = new Set(own.map((mod) => mod.name));
  const edges: GraphEdge[] = [];
  for (const mod of own) {
    for (const imported of declaredImports(map, mod)) {
      if (!ownNames.has(imported.name) || imported.name === mod.name) continue;
      if (!edges.some((edge) => edge.from === mod.name && edge.to === imported.name)) {
        edges.push({ from: mod.name, to: imported.name, cycle: false, violation: false });
      }
    }
  }

  const here = result.rules.violations.filter((violation) => violation.targets.includes(outcome.label));
  const inCycle = new Set(
    here.filter((violation) => violation.rule === "no-circular-modules").flatMap((violation) => violation.subject.split(",")),
  );
  const layerBreaks = new Set(here.filter((violation) => violation.rule === "layer-imports").map((violation) => violation.subject));
  for (const edge of edges) {
    edge.cycle = inCycle.has(edge.from) && inCycle.has(edge.to);
    edge.violation = layerBreaks.has(`${edge.from}>${edge.to}`);
  }

  const publicMarkers = new Set(result.config.vocabulary.publicRoute.map((name) => name.toLowerCase()));
  const controllers = new Map(map.providers.map((provider) => [provider.id, provider]));
  const appWideGuard =
    map.providers.some((provider) => provider.globalEnhancer && provider.enhancer === "guard") ||
    (map.bootstrap?.globalGuards.length ?? 0) > 0;
  let guarded = 0;
  let markedPublic = 0;
  for (const route of map.routes) {
    const isPublic = (route.source?.decorators ?? []).some((d) => publicMarkers.has(d.name.toLowerCase()));
    const ownGuard = (controllers.get(route.controllerId)?.enhancers ?? []).some(
      (enhancer) => enhancer.kind === "guard" && (enhancer.method === null || enhancer.method === route.handler),
    );
    if (isPublic) markedPublic += 1;
    else if (appWideGuard || ownGuard) guarded += 1;
  }

  const modules = own.map((mod): ModuleMetric => {
    const fanIn = edges.filter((edge) => edge.to === mod.name).length;
    const fanOut = edges.filter((edge) => edge.from === mod.name).length;
    const providers = map.providers.filter((p) => p.moduleId === mod.id && p.kind === "provider" && p.origin !== "core");
    const mentions = (violation: Violation) =>
      violation.file === mod.file || violation.message.includes(mod.name) || violation.subject.split(/[,>.@<]/).includes(mod.name);
    return {
      name: mod.name,
      file: mod.file,
      line: mod.line,
      layer: layerOf(mod),
      global: mod.global,
      fanIn,
      fanOut,
      instability: fanIn + fanOut === 0 ? null : Math.round((fanOut / (fanIn + fanOut)) * 100) / 100,
      providers: providers.length,
      exported: providers.filter((provider) => provider.exported).length,
      routes: map.routes.filter((route) => route.moduleName === mod.name).length,
      violations: here.filter(mentions).length,
    };
  });

  return {
    ...base,
    counts: {
      modules: own.length,
      providers: map.providers.filter((p) => p.origin === "app" && p.kind === "provider").length,
      controllers: map.providers.filter((p) => p.kind === "controller").length,
      routes: map.routes.length,
      entities: map.entities.length,
      handlers: map.handlers.length,
    },
    routes: { total: map.routes.length, guarded, markedPublic, open: map.routes.length - guarded - markedPublic, appWideGuard },
    modules: modules.sort((a, b) => a.name.localeCompare(b.name)),
    edges,
  };
}

export function buildReportData(result: CheckResult, toolVersion: string, now = new Date()): ReportData {
  const layers = buildLayers(result.config);
  const project = result.targets.find((outcome) => outcome.map)?.map?.project.name ?? "app";
  return {
    tool: { name: "nest-atlas", version: toolVersion },
    project,
    generatedAt: now.toISOString(),
    passed: result.passed,
    configFile: result.configFile !== null,
    layers: layers.names,
    targets: result.targets.map((outcome) => targetReport(outcome, result, layers.ofModule)),
    violations: result.rules.violations,
    clean: result.rules.clean,
    resolved: result.resolved,
    analysis: null,
  };
}

const TOP = 12;
const MAX_VIOLATIONS = 60;

/**
 * The facts in a form an agent can read without spending its context: totals and the extremes,
 * not every module. Everything the review skill may cite appears here by name or by key.
 */
export function summarizeFacts(data: ReportData): object {
  const byRule: Record<string, { error: number; warn: number; new: number }> = {};
  for (const violation of data.violations) {
    const entry = (byRule[violation.rule] ??= { error: 0, warn: 0, new: 0 });
    entry[violation.severity] += 1;
    if (violation.isNew) entry.new += 1;
  }
  return {
    project: data.project,
    passed: data.passed,
    layers: data.layers,
    rulesClean: data.clean,
    violationsByRule: byRule,
    violations: data.violations.slice(0, MAX_VIOLATIONS).map((violation) => ({
      key: violation.key,
      severity: violation.severity,
      isNew: violation.isNew,
      message: violation.message,
      file: violation.file,
      line: violation.line,
      why: violation.why,
      fix: violation.fix,
      targets: violation.targets,
    })),
    violationsOmitted: Math.max(0, data.violations.length - MAX_VIOLATIONS),
    baselineEntriesAlreadyFixed: data.resolved,
    targets: data.targets.map((target) => {
      const top = (field: "fanIn" | "fanOut" | "providers" | "violations") =>
        [...target.modules]
          .filter((mod) => mod[field] > 0)
          .sort((a, b) => b[field] - a[field] || a.name.localeCompare(b.name))
          .slice(0, TOP)
          .map((mod) => ({ module: mod.name, layer: mod.layer, [field]: mod[field] }));
      const perLayer: Record<string, number> = {};
      for (const mod of target.modules) perLayer[mod.layer ?? "(no layer)"] = (perLayer[mod.layer ?? "(no layer)"] ?? 0) + 1;
      return {
        label: target.label,
        starts: target.ok,
        failure: target.failure,
        counts: target.counts,
        routes: target.routes,
        modulesPerLayer: perLayer,
        importEdges: target.edges.length,
        edgesInCycles: target.edges.filter((edge) => edge.cycle).length,
        mostDependedOn: top("fanIn"),
        dependsOnMost: top("fanOut"),
        largestByProviders: top("providers"),
        mostViolations: top("violations"),
        modulesNothingImports: target.modules.filter((mod) => mod.fanIn === 0 && !mod.global).map((mod) => mod.name).slice(0, 30),
      };
    }),
  };
}
