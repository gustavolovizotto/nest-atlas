import * as path from "node:path";
import { z } from "zod";
import {
  APP_MAP_SCHEMA_VERSION,
  AppMapSchema,
  EnhancerKindSchema,
  type AppMap,
  type AppModule,
  type AppProvider,
  type AppRoute,
  type EnhancerKind,
  type Origin,
} from "../model/app-map";
import type { LoaderKind } from "../project/detect";
import type { ProbeSuccess } from "./probe-child";

/**
 * The parts of Nest's SerializedGraph that we rely on. Parsed leniently: Nest adds fields
 * between versions, and an unknown field must not break the map.
 */
const RawNodeSchema = z.looseObject({
  id: z.string(),
  label: z.string(),
  parent: z.string().optional(),
  metadata: z.looseObject({
    type: z.string(),
    global: z.boolean().optional(),
    dynamic: z.boolean().optional(),
    internal: z.boolean().optional(),
    sourceModuleName: z.string().optional(),
    exported: z.boolean().optional(),
    scope: z.number().optional(),
    token: z.unknown().optional(),
    subtype: z.string().optional(),
    enhancers: z
      .array(
        z.looseObject({
          id: z.string().optional(),
          name: z.string().optional(),
          methodKey: z.string().optional(),
          subtype: z.string(),
        }),
      )
      .optional(),
  }),
});

const RawEdgeSchema = z.looseObject({
  source: z.string(),
  target: z.string(),
  metadata: z.looseObject({
    type: z.string(),
    keyOrIndex: z.union([z.string(), z.number()]).optional(),
    injectionType: z.string().optional(),
  }),
});

const RawEntrypointSchema = z.looseObject({
  type: z.string(),
  methodName: z.string(),
  className: z.string(),
  classNodeId: z.string(),
  metadata: z.looseObject({
    path: z.string().optional(),
    requestMethod: z.string().optional(),
    methodVersion: z.unknown().optional(),
    controllerVersion: z.unknown().optional(),
  }),
});

const RawGraphSchema = z.looseObject({
  nodes: z.record(z.string(), RawNodeSchema),
  edges: z.record(z.string(), RawEdgeSchema),
  entrypoints: z.record(z.string(), z.array(RawEntrypointSchema)).default({}),
});

type RawNode = z.infer<typeof RawNodeSchema>;

export interface NormalizeContext {
  projectName: string;
  projectRoot: string;
  loader: LoaderKind;
  toolVersion: string;
  now?: Date;
}

// Mirrors the Scope enum of @nestjs/common.
const SCOPES = ["DEFAULT", "TRANSIENT", "REQUEST"] as const;
const CLASS_KINDS = new Set(["provider", "controller", "injectable", "middleware"]);

interface Location {
  origin: Origin;
  file: string | null;
  package: string | null;
}

function packageOf(file: string): string | null {
  const parts = file.split(/[\\/]/);
  const at = parts.lastIndexOf("node_modules");
  const first = parts[at + 1];
  if (at === -1 || !first) return null;
  const second = parts[at + 2];
  return first.startsWith("@") && second ? `${first}/${second}` : first;
}

function locate(file: string | undefined, root: string): Location | null {
  if (!file) return null;
  const pkg = packageOf(file);
  if (pkg) return { origin: "library", file: null, package: pkg };
  const relative = path.relative(root, file);
  if (relative.startsWith("..") || path.isAbsolute(relative)) {
    return { origin: "library", file: null, package: null };
  }
  return { origin: "app", file: relative.split(path.sep).join("/"), package: null };
}

function enhancerKind(value: string | undefined): EnhancerKind | null {
  const parsed = EnhancerKindSchema.safeParse(value);
  return parsed.success ? parsed.data : null;
}

function versionOf(...candidates: unknown[]): string | null {
  for (const candidate of candidates) {
    if (candidate === undefined || candidate === null) continue;
    return Array.isArray(candidate) ? candidate.map(String).join(",") : String(candidate);
  }
  return null;
}

export function normalizeProbeResult(probe: ProbeSuccess, context: NormalizeContext): AppMap {
  const graph = RawGraphSchema.parse(probe.graph);
  const nodes = Object.values(graph.nodes);
  const nodeById = new Map(nodes.map((node) => [node.id, node]));
  const moduleNodes = nodes.filter((node) => node.metadata.type === "module");
  const classNodes = nodes.filter((node) => CLASS_KINDS.has(node.metadata.type));

  const moduleLocation = new Map<string, Location>();
  for (const node of moduleNodes) {
    const located = locate(probe.files[node.id], context.projectRoot);
    moduleLocation.set(
      node.id,
      node.metadata.internal
        ? { origin: "core", file: null, package: "@nestjs/core" }
        : (located ?? { origin: "library", file: null, package: null }),
    );
  }

  const locationOfClass = (node: RawNode): Location => {
    if (node.metadata.internal) return { origin: "core", file: null, package: "@nestjs/core" };
    const located = locate(probe.files[node.id], context.projectRoot);
    if (located) return located;
    // No class behind the token (repositories, values, factories): it belongs where its module does.
    const owner = node.parent ? moduleLocation.get(node.parent) : undefined;
    return { origin: owner?.origin ?? "library", file: null, package: owner?.package ?? null };
  };

  const modules = new Map<string, AppModule>();
  for (const node of moduleNodes) {
    const location = moduleLocation.get(node.id);
    if (!location) continue;
    modules.set(node.id, {
      id: node.id,
      name: node.label,
      ...location,
      global: node.metadata.global ?? false,
      dynamic: node.metadata.dynamic ?? false,
      imports: [],
      reexports: probe.reexports[node.id] ?? [],
      providers: [],
      controllers: [],
    });
  }

  const providers = new Map<string, AppProvider>();
  for (const node of classNodes) {
    const owner = node.parent ? modules.get(node.parent) : undefined;
    if (!owner) continue;
    const token = typeof node.metadata.token === "string" ? node.metadata.token : null;
    const provider: AppProvider = {
      id: node.id,
      name: node.label,
      token: token && token !== node.label ? token : null,
      kind: node.metadata.type as AppProvider["kind"],
      enhancer: enhancerKind(node.metadata.subtype),
      globalEnhancer: node.metadata.global === true,
      moduleId: owner.id,
      moduleName: owner.name,
      ...locationOfClass(node),
      scope: SCOPES[node.metadata.scope ?? 0] ?? "DEFAULT",
      exported: node.metadata.exported ?? false,
      dependencies: [],
      enhancers: [],
    };
    for (const attached of node.metadata.enhancers ?? []) {
      const kind = enhancerKind(attached.subtype);
      const name = attached.name ?? (attached.id ? nodeById.get(attached.id)?.label : undefined);
      if (kind && name) provider.enhancers.push({ name, kind, method: attached.methodKey ?? null });
    }
    providers.set(node.id, provider);
    (provider.kind === "controller" ? owner.controllers : owner.providers).push(node.id);
  }

  for (const edge of Object.values(graph.edges)) {
    if (edge.metadata.type === "module-to-module") {
      const source = modules.get(edge.source);
      if (source && modules.has(edge.target) && edge.source !== edge.target) {
        if (!source.imports.includes(edge.target)) source.imports.push(edge.target);
      }
    } else if (edge.metadata.type === "class-to-class") {
      const source = providers.get(edge.source);
      const target = providers.get(edge.target);
      if (source && target) {
        source.dependencies.push({
          id: target.id,
          name: target.name,
          moduleName: target.moduleName,
          via: edge.metadata.injectionType === "constructor" ? "constructor" : "property",
          position: edge.metadata.keyOrIndex ?? null,
        });
      }
    }
  }

  const routes: AppRoute[] = [];
  for (const entrypoints of Object.values(graph.entrypoints)) {
    for (const entry of entrypoints) {
      if (entry.type !== "http-endpoint") continue;
      const controller = providers.get(entry.classNodeId);
      if (!controller || !entry.metadata.path || !entry.metadata.requestMethod) continue;
      routes.push({
        id: `${entry.metadata.requestMethod} ${entry.metadata.path}`,
        method: entry.metadata.requestMethod,
        path: entry.metadata.path,
        controllerId: controller.id,
        controller: controller.name,
        handler: entry.methodName,
        moduleName: controller.moduleName,
        version: versionOf(entry.metadata.methodVersion, entry.metadata.controllerVersion),
      });
    }
  }

  const byName = <T extends { name: string; id: string }>(a: T, b: T) =>
    a.name.localeCompare(b.name) || a.id.localeCompare(b.id);
  for (const provider of providers.values()) {
    provider.dependencies.sort(
      (a, b) => String(a.position ?? "").localeCompare(String(b.position ?? ""), "en", { numeric: true }),
    );
  }

  return AppMapSchema.parse({
    schemaVersion: APP_MAP_SCHEMA_VERSION,
    generatedAt: (context.now ?? new Date()).toISOString(),
    tool: { name: "nest-atlas", version: context.toolVersion },
    project: {
      name: context.projectName,
      nestVersion: probe.nestVersion,
      platform: probe.platform,
    },
    engine: {
      probe: { loader: context.loader, elapsedMs: probe.elapsedMs, initError: probe.initError },
    },
    modules: [...modules.values()].sort(byName),
    providers: [...providers.values()].sort(byName),
    routes: routes.sort((a, b) => a.path.localeCompare(b.path) || a.method.localeCompare(b.method)),
  } satisfies AppMap);
}
