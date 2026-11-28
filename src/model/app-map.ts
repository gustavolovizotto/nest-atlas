import { z } from "zod";

/**
 * AppMap: the single normalized picture of a NestJS application.
 * Engines (runtime probe, static analysis) write it; tools only read it.
 * Changing a field here is a breaking change for every tool response.
 */
export const APP_MAP_SCHEMA_VERSION = 1;

/** `app`: the user's code. `library`: an installed package. `core`: Nest's own internals. */
export const OriginSchema = z.enum(["app", "library", "core"]);
export const ProviderKindSchema = z.enum(["provider", "controller", "injectable", "middleware"]);
export const EnhancerKindSchema = z.enum(["guard", "pipe", "interceptor", "filter"]);
export const ScopeSchema = z.enum(["DEFAULT", "TRANSIENT", "REQUEST"]);

const LocationShape = {
  origin: OriginSchema,
  /** Path relative to the project root, forward slashes. Only for `app` code. */
  file: z.string().nullable(),
  /** npm package the class comes from. Only for `library` code. */
  package: z.string().nullable(),
};

export const ModuleSchema = z.object({
  id: z.string(),
  name: z.string(),
  ...LocationShape,
  global: z.boolean(),
  dynamic: z.boolean(),
  /** Ids of the modules this one can see: its own imports plus every global module. */
  imports: z.array(z.string()),
  /** Names of modules re-exported by this one. */
  reexports: z.array(z.string()),
  providers: z.array(z.string()),
  controllers: z.array(z.string()),
});

export const DependencySchema = z.object({
  id: z.string(),
  name: z.string(),
  moduleName: z.string(),
  via: z.enum(["constructor", "property"]),
  /** Constructor parameter index, or property name. */
  position: z.union([z.number(), z.string()]).nullable(),
});

export const AttachedEnhancerSchema = z.object({
  name: z.string(),
  kind: EnhancerKindSchema,
  /** Handler it is attached to; null when it covers the whole class. */
  method: z.string().nullable(),
});

export const ProviderSchema = z.object({
  id: z.string(),
  name: z.string(),
  /** Injection token, when it is not simply the class name. */
  token: z.string().nullable(),
  kind: ProviderKindSchema,
  /** Set when the class is a guard, pipe, interceptor or filter. */
  enhancer: EnhancerKindSchema.nullable(),
  /** True when registered app-wide through APP_GUARD, APP_PIPE, APP_INTERCEPTOR or APP_FILTER. */
  globalEnhancer: z.boolean(),
  moduleId: z.string(),
  moduleName: z.string(),
  ...LocationShape,
  scope: ScopeSchema,
  /** Whether the owning module exports it, making it usable by importers. */
  exported: z.boolean(),
  dependencies: z.array(DependencySchema),
  enhancers: z.array(AttachedEnhancerSchema),
});

export const RouteSchema = z.object({
  id: z.string(),
  method: z.string(),
  path: z.string(),
  controllerId: z.string(),
  controller: z.string(),
  handler: z.string(),
  moduleName: z.string(),
  version: z.string().nullable(),
});

export const AppMapSchema = z.object({
  schemaVersion: z.literal(APP_MAP_SCHEMA_VERSION),
  generatedAt: z.string(),
  tool: z.object({ name: z.string(), version: z.string() }),
  project: z.object({
    name: z.string(),
    nestVersion: z.string(),
    /** `express`, `fastify`, or null when there is no HTTP adapter. */
    platform: z.string().nullable(),
  }),
  engine: z.object({
    probe: z.object({
      loader: z.enum(["ts-node", "dist"]),
      elapsedMs: z.number(),
      /** Error raised by app.init() in preview mode; the graph may be partial when set. */
      initError: z.string().nullable(),
    }),
  }),
  modules: z.array(ModuleSchema),
  providers: z.array(ProviderSchema),
  routes: z.array(RouteSchema),
});

export type Origin = z.infer<typeof OriginSchema>;
export type ProviderKind = z.infer<typeof ProviderKindSchema>;
export type EnhancerKind = z.infer<typeof EnhancerKindSchema>;
export type AppModule = z.infer<typeof ModuleSchema>;
export type AppProvider = z.infer<typeof ProviderSchema>;
export type AppDependency = z.infer<typeof DependencySchema>;
export type AppRoute = z.infer<typeof RouteSchema>;
export type AppMap = z.infer<typeof AppMapSchema>;
