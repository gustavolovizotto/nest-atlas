import { z } from "zod";

/**
 * AppMap: the single normalized picture of a NestJS application.
 * Engines (runtime probe, static analysis) write it; tools only read it.
 * Changing a field here is a breaking change for every tool response.
 */
export const APP_MAP_SCHEMA_VERSION = 3;

/** `app`: the user's code. `library`: an installed package. `core`: Nest's own internals. */
export const OriginSchema = z.enum(["app", "library", "core"]);
export const ProviderKindSchema = z.enum(["provider", "controller", "injectable", "middleware"]);
export const EnhancerKindSchema = z.enum(["guard", "pipe", "interceptor", "filter"]);
export const ScopeSchema = z.enum(["DEFAULT", "TRANSIENT", "REQUEST"]);

const LocationShape = {
  origin: OriginSchema,
  /** Path relative to the project root, forward slashes. Only for `app` code. */
  file: z.string().nullable(),
  /** 1-based line of the class declaration, when the static engine found it. */
  line: z.number().nullable(),
  /** npm package the class comes from. Only for `library` code. */
  package: z.string().nullable(),
};

/** A decorator as written in the source: `@Roles("admin")` is `{ name: "Roles", args: '"admin"' }`. */
export const DecoratorSchema = z.object({ name: z.string(), args: z.string() });

export const ModuleSchema = z.object({
  id: z.string(),
  name: z.string(),
  ...LocationShape,
  global: z.boolean(),
  dynamic: z.boolean(),
  /** Ids of the modules this one can see: its own imports plus every global module. */
  imports: z.array(z.string()),
  /** Module names written in the `imports` array of @Module; null when the source was not read. */
  declaredImports: z.array(z.string()).nullable(),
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

export const RouteParamSchema = z.object({
  /** `body`, `query`, `param`, `headers`, or the name of a custom parameter decorator. */
  source: z.string(),
  /** The key picked from the source, as in @Param("id"); null when the whole object is taken. */
  key: z.string().nullable(),
  name: z.string(),
  type: z.string(),
});

/** What the static engine read from the handler's source. Null on a route when it was not found. */
export const RouteSourceSchema = z.object({
  file: z.string(),
  line: z.number(),
  /** Decorators on the handler and on its controller class, HTTP-method decorators excluded. */
  decorators: z.array(DecoratorSchema.extend({ on: z.enum(["handler", "controller"]) })),
  params: z.array(RouteParamSchema),
  returnType: z.string().nullable(),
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
  source: RouteSourceSchema.nullable(),
});

export const ShapePropertySchema = z.object({
  name: z.string(),
  type: z.string(),
  optional: z.boolean(),
  decorators: z.array(DecoratorSchema),
});

/** A class used as data: a DTO in a route signature, or an entity. */
export const ShapeSchema = z.object({
  name: z.string(),
  file: z.string(),
  line: z.number(),
  /** Text of the `extends` clause, e.g. `PartialType(CreateUserDto)`. */
  extends: z.string().nullable(),
  properties: z.array(ShapePropertySchema),
});

export const EntityColumnSchema = z.object({
  name: z.string(),
  type: z.string(),
  /** `primary`, `column`, `relation` or `date`, from the decorator that declares it. */
  kind: z.enum(["primary", "column", "relation", "date"]),
  decorator: DecoratorSchema,
  /** Class the column was declared in, when inherited from a base class. */
  inheritedFrom: z.string().nullable(),
});

export const EntitySchema = z.object({
  name: z.string(),
  /** Table name given to @Entity; null when the ORM derives it from the class name. */
  table: z.string().nullable(),
  file: z.string(),
  line: z.number(),
  extends: z.string().nullable(),
  columns: z.array(EntityColumnSchema),
});

export const HandlerSchema = z.object({
  /** `event`, `cron`, `interval`, `timeout`, `queue`, `message` or `websocket`. */
  kind: z.enum(["event", "cron", "interval", "timeout", "queue", "message", "websocket"]),
  /** Event name, cron expression, queue name... as written in the decorator. */
  pattern: z.string(),
  className: z.string(),
  method: z.string(),
  /** Module that registers the class, when known. */
  moduleName: z.string().nullable(),
  file: z.string(),
  line: z.number(),
});

export const ConfigKeySchema = z.object({
  key: z.string(),
  uses: z.array(
    z.object({ file: z.string(), line: z.number(), via: z.enum(["process.env", "ConfigService"]) }),
  ),
});

/** What main.ts sets on the application object. The runtime probe never runs main.ts. */
export const BootstrapSchema = z.object({
  file: z.string(),
  globalPrefix: z.string().nullable(),
  versioning: z.string().nullable(),
  globalPipes: z.array(z.string()),
  globalGuards: z.array(z.string()),
  globalInterceptors: z.array(z.string()),
  globalFilters: z.array(z.string()),
  cors: z.boolean(),
});

export const AppMapSchema = z.object({
  schemaVersion: z.literal(APP_MAP_SCHEMA_VERSION),
  generatedAt: z.string(),
  tool: z.object({ name: z.string(), version: z.string() }),
  project: z.object({
    name: z.string(),
    /** Which app (root module) of the project this map is of. `app` when the project has one. */
    app: z.string(),
    /** Which profile (set of env variables) the app was loaded under. */
    profile: z.string(),
    /** Version of @nestjs/core installed in the project; null when it could not be read. */
    nestVersion: z.string().nullable(),
    /** `express`, `fastify`, or null when unknown. */
    platform: z.string().nullable(),
  }),
  engine: z.object({
    /** Null when the app could not be loaded; `probeFailure` then says why. */
    probe: z
      .object({
        loader: z.enum(["ts-node", "dist"]),
        elapsedMs: z.number(),
        /** Error raised by app.init() in preview mode; the graph may be partial when set. */
        initError: z.string().nullable(),
      })
      .nullable(),
    probeFailure: z.object({ stage: z.string(), message: z.string() }).nullable(),
    /** Null when no TypeScript source was found to read. */
    static: z.object({ elapsedMs: z.number(), files: z.number() }).nullable(),
  }),
  modules: z.array(ModuleSchema),
  providers: z.array(ProviderSchema),
  routes: z.array(RouteSchema),
  shapes: z.array(ShapeSchema),
  entities: z.array(EntitySchema),
  handlers: z.array(HandlerSchema),
  configKeys: z.array(ConfigKeySchema),
  bootstrap: BootstrapSchema.nullable(),
});

export type Origin = z.infer<typeof OriginSchema>;
export type ProviderKind = z.infer<typeof ProviderKindSchema>;
export type EnhancerKind = z.infer<typeof EnhancerKindSchema>;
export type Decorator = z.infer<typeof DecoratorSchema>;
export type AppModule = z.infer<typeof ModuleSchema>;
export type AppProvider = z.infer<typeof ProviderSchema>;
export type AppDependency = z.infer<typeof DependencySchema>;
export type AppRoute = z.infer<typeof RouteSchema>;
export type RouteSource = z.infer<typeof RouteSourceSchema>;
export type Shape = z.infer<typeof ShapeSchema>;
export type Entity = z.infer<typeof EntitySchema>;
export type Handler = z.infer<typeof HandlerSchema>;
export type ConfigKey = z.infer<typeof ConfigKeySchema>;
export type Bootstrap = z.infer<typeof BootstrapSchema>;
export type AppMap = z.infer<typeof AppMapSchema>;
