import * as fs from "node:fs";
import { createRequire } from "node:module";
import * as path from "node:path";
import type { AtlasConfig } from "../config/config";
import { APP_MAP_SCHEMA_VERSION, AppMapSchema, type AppMap } from "../model/app-map";
import { normalizeProbeResult } from "../probe/normalize";
import type { ProbeFailure, ProbeSuccess } from "../probe/probe-child";
import type { ProjectInfo } from "../project/detect";
import {
  ClassIndex,
  deriveEntities,
  deriveGraph,
  deriveHandlers,
  deriveShapes,
  routesOfClass,
  type StaticRoute,
} from "../static/derive";
import type { StaticFacts } from "../static/scan";

export interface AssembleInput {
  project: ProjectInfo;
  /** The project's atlas.config.json; its vocabulary shapes what counts as a handler. */
  config?: AtlasConfig;
  /** What Nest reported, or null when the app could not be loaded. */
  probe: ProbeSuccess | null;
  probeFailure: Pick<ProbeFailure, "stage" | "message"> | null;
  /** What the source says, or null when there was no source to read. */
  facts: StaticFacts | null;
  toolVersion: string;
  now?: Date;
}

function readJson(file: string): Record<string, unknown> | null {
  try {
    return JSON.parse(fs.readFileSync(file, "utf8")) as Record<string, unknown>;
  } catch {
    return null;
  }
}

function installedNestVersion(root: string): string | null {
  // Resolved the way Node would, so a hoisted install (monorepo) is found too.
  try {
    const file = createRequire(path.join(root, "package.json")).resolve("@nestjs/core/package.json");
    const pkg = readJson(file);
    return typeof pkg?.version === "string" ? pkg.version : null;
  } catch {
    return null;
  }
}

function declaredPlatform(root: string): string | null {
  const pkg = readJson(path.join(root, "package.json"));
  const dependencies = { ...(pkg?.dependencies as object), ...(pkg?.devDependencies as object) };
  if ("@nestjs/platform-fastify" in dependencies) return "fastify";
  if ("@nestjs/platform-express" in dependencies) return "express";
  return null;
}

/**
 * Joins the two engines into one AppMap.
 * The runtime graph is the authority on how the app is wired; the source adds what the graph
 * does not carry (lines, signatures, decorators, entities, config). Without a runtime graph,
 * the wiring is inferred from the decorators instead.
 */
export function assembleMap(input: AssembleInput): AppMap {
  const { project, probe, facts } = input;
  const index = facts ? new ClassIndex(facts) : null;

  const graph = probe
    ? normalizeProbeResult(probe, { projectRoot: project.root })
    : index
      ? deriveGraph(index)
      : { modules: [], providers: [], routes: [] };

  if (probe && index && facts) {
    for (const mod of graph.modules) {
      if (mod.origin !== "app") continue;
      const declared = facts.modules.find((m) => m.name === mod.name && (!mod.file || m.file === mod.file))
        ?? facts.modules.find((m) => m.name === mod.name);
      if (!declared) continue;
      mod.file = declared.file;
      mod.line = declared.line;
      mod.declaredImports = [...new Set(declared.imports)];
    }
    for (const provider of graph.providers) {
      if (provider.origin !== "app") continue;
      const cls = index.find(provider.name, provider.file);
      if (!cls) continue;
      // Point at the source even when the app was loaded from a compiled build.
      provider.file = cls.file;
      provider.line = cls.line;
    }

    const staticRoutes = new Map<string, StaticRoute>();
    for (const controller of graph.providers.filter((provider) => provider.kind === "controller")) {
      const cls = index.find(controller.name, controller.file);
      for (const route of cls ? routesOfClass(cls) : []) {
        staticRoutes.set(`${controller.id}.${route.handler}`, route);
      }
    }
    for (const route of graph.routes) {
      const found = staticRoutes.get(`${route.controllerId}.${route.handler}`);
      if (found) route.source = found.source;
    }
  }

  const moduleOf = (className: string) =>
    graph.providers.find((provider) => provider.name === className)?.moduleName ?? null;

  return AppMapSchema.parse({
    schemaVersion: APP_MAP_SCHEMA_VERSION,
    generatedAt: (input.now ?? new Date()).toISOString(),
    tool: { name: "nest-atlas", version: input.toolVersion },
    project: {
      name: project.name,
      app: project.target.app,
      profile: project.target.profile,
      nestVersion: probe?.nestVersion ?? installedNestVersion(project.root),
      platform: probe?.platform ?? declaredPlatform(project.root),
    },
    engine: {
      probe:
        probe && project.loader
          ? { loader: project.loader, elapsedMs: probe.elapsedMs, initError: probe.initError }
          : null,
      probeFailure: probe ? null : input.probeFailure,
      static: facts ? { elapsedMs: facts.elapsedMs, files: facts.files } : null,
    },
    modules: graph.modules,
    providers: graph.providers,
    routes: graph.routes,
    shapes: index ? deriveShapes(index, graph.routes) : [],
    entities: index ? deriveEntities(index) : [],
    handlers: index ? deriveHandlers(index, moduleOf, input.config?.vocabulary.handlers ?? []) : [],
    configKeys: facts?.configKeys ?? [],
    bootstrap: facts?.bootstrap ?? null,
  } satisfies AppMap);
}
