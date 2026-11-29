import type {
  AppModule,
  AppProvider,
  AppRoute,
  Decorator,
  EnhancerKind,
  Entity,
  Handler,
  RouteSource,
  Shape,
} from "../model/app-map";
import { unquote, type StaticClass, type StaticFacts, type StaticMethod } from "./scan";

/**
 * Static engine, step 2: turn the facts read from the source into the things tools talk about.
 * Everything here is inferred from syntax, so it follows the common NestJS conventions and
 * says nothing about what it cannot see (values computed at runtime, dynamic modules).
 */

const HTTP_METHODS = new Set(["Get", "Post", "Put", "Patch", "Delete", "Options", "Head", "All", "Search"]);
const PARAM_SOURCES: Record<string, string> = {
  Body: "body",
  Query: "query",
  Param: "param",
  Headers: "headers",
  Req: "request",
  Request: "request",
  Res: "response",
  Response: "response",
  UploadedFile: "file",
  UploadedFiles: "files",
  Session: "session",
  Ip: "ip",
  HostParam: "host",
};
const ENHANCER_DECORATORS: Record<string, EnhancerKind> = {
  UseGuards: "guard",
  UsePipes: "pipe",
  UseInterceptors: "interceptor",
  UseFilters: "filter",
};
const ENHANCER_INTERFACES: Record<string, EnhancerKind> = {
  CanActivate: "guard",
  PipeTransform: "pipe",
  NestInterceptor: "interceptor",
  ExceptionFilter: "filter",
};
const APP_TOKENS: Record<string, EnhancerKind> = {
  APP_GUARD: "guard",
  APP_PIPE: "pipe",
  APP_INTERCEPTOR: "interceptor",
  APP_FILTER: "filter",
};

/** First string found in a decorator's arguments: `"users"`, `{ path: "users" }` or `["users"]`. */
function firstString(args: string, property?: string): string | null {
  if (property) {
    const match = new RegExp(`\\b${property}\\s*:\\s*(["'\`])([^"'\`]*)\\1`).exec(args);
    if (match) return match[2] ?? null;
  }
  if (args.trimStart().startsWith("{")) return null;
  const match = /(["'`])([^"'`]*)\1/.exec(args);
  return match ? (match[2] ?? null) : null;
}

const joinPath = (...parts: (string | null)[]) => {
  const joined = parts
    .filter((part): part is string => Boolean(part))
    .join("/")
    .replace(/\/+/g, "/")
    .replace(/\/$/, "");
  return joined.startsWith("/") ? joined || "/" : `/${joined}`;
};

const hasDecorator = (cls: { decorators: Decorator[] }, name: string) =>
  cls.decorators.some((decorator) => decorator.name === name);

/** Class names mentioned in a type: `Promise<UserDto[]>` -> ["Promise", "UserDto"]. */
const typeNames = (type: string) => type.match(/\b[A-Z][A-Za-z0-9_]*\b/g) ?? [];

/** Class names passed to a decorator: `RolesGuard, new ThrottlerGuard()` -> both names. */
const classNamesIn = (args: string) =>
  args
    .split(",")
    .map((part) => /\b([A-Z][A-Za-z0-9_]*)\b/.exec(part)?.[1])
    .filter((name): name is string => Boolean(name));

export class ClassIndex {
  private readonly byName = new Map<string, StaticClass[]>();

  constructor(readonly facts: StaticFacts) {
    for (const cls of facts.classes) {
      this.byName.set(cls.name, [...(this.byName.get(cls.name) ?? []), cls]);
    }
  }

  /** The class with this name; `file` settles it when several share the name. */
  find(name: string, file?: string | null): StaticClass | undefined {
    const candidates = this.byName.get(name) ?? [];
    return candidates.find((cls) => cls.file === file) ?? candidates[0];
  }
}

export interface StaticRoute {
  controller: string;
  handler: string;
  method: string;
  path: string;
  version: string | null;
  source: RouteSource;
}

function routeSource(cls: StaticClass, method: StaticMethod): RouteSource {
  return {
    file: cls.file,
    line: method.line,
    decorators: [
      ...method.decorators
        .filter((decorator) => !HTTP_METHODS.has(decorator.name))
        .map((decorator) => ({ ...decorator, on: "handler" as const })),
      ...cls.decorators
        .filter((decorator) => decorator.name !== "Controller")
        .map((decorator) => ({ ...decorator, on: "controller" as const })),
    ],
    params: method.params.map((param) => {
      const decorator = param.decorators[0];
      return {
        source: decorator ? (PARAM_SOURCES[decorator.name] ?? decorator.name) : "unknown",
        key: decorator ? firstString(decorator.args) : null,
        name: param.name,
        type: param.type,
      };
    }),
    returnType: method.returnType,
  };
}

export function routesOfClass(cls: StaticClass): StaticRoute[] {
  const controller = cls.decorators.find((decorator) => decorator.name === "Controller");
  if (!controller) return [];
  const prefix = firstString(controller.args, "path");
  const classVersion = firstString(controller.args.startsWith("{") ? controller.args : "", "version");
  const routes: StaticRoute[] = [];
  for (const method of cls.methods) {
    const http = method.decorators.find((decorator) => HTTP_METHODS.has(decorator.name));
    if (!http) continue;
    const version = method.decorators.find((decorator) => decorator.name === "Version");
    routes.push({
      controller: cls.name,
      handler: method.name,
      method: http.name.toUpperCase(),
      path: joinPath(prefix, firstString(http.args)),
      version: version ? firstString(version.args) : classVersion,
      source: routeSource(cls, method),
    });
  }
  return routes;
}

/** Property decorators of TypeORM and MikroORM. The names do not collide, so both are read without configuration. */
const COLUMN_KINDS: Record<string, Entity["columns"][number]["kind"]> = {
  // MikroORM
  PrimaryKey: "primary",
  SerializedPrimaryKey: "primary",
  Property: "column",
  Enum: "column",
  Formula: "column",
  Embedded: "column",
  // TypeORM
  PrimaryGeneratedColumn: "primary",
  PrimaryColumn: "primary",
  ObjectIdColumn: "primary",
  Column: "column",
  VersionColumn: "column",
  VirtualColumn: "column",
  CreateDateColumn: "date",
  UpdateDateColumn: "date",
  DeleteDateColumn: "date",
  ManyToOne: "relation",
  OneToMany: "relation",
  OneToOne: "relation",
  ManyToMany: "relation",
};

function columnsOf(cls: StaticClass, index: ClassIndex, inheritedFrom: string | null, depth = 0): Entity["columns"] {
  const own: Entity["columns"] = [];
  for (const property of cls.properties) {
    const decorator = property.decorators.find((candidate) => candidate.name in COLUMN_KINDS);
    const kind = decorator ? COLUMN_KINDS[decorator.name] : undefined;
    if (!decorator || !kind) continue;
    own.push({ name: property.name, type: property.type, kind, decorator, inheritedFrom });
  }
  const parentName = cls.extends ? typeNames(cls.extends)[0] : undefined;
  const parent = parentName && depth < 4 ? index.find(parentName) : undefined;
  return parent ? [...columnsOf(parent, index, parent.name, depth + 1), ...own] : own;
}

export function deriveEntities(index: ClassIndex): Entity[] {
  return index.facts.classes
    .filter((cls) => hasDecorator(cls, "Entity") || hasDecorator(cls, "ChildEntity"))
    .map((cls) => {
      const decorator = cls.decorators.find((d) => d.name === "Entity" || d.name === "ChildEntity");
      return {
        name: cls.name,
        // TypeORM: @Entity("users") or { name }. MikroORM: { tableName }.
        table: decorator ? (firstString(decorator.args, "tableName") ?? firstString(decorator.args, "name")) : null,
        file: cls.file,
        line: cls.line,
        extends: cls.extends,
        columns: columnsOf(cls, index, null),
      };
    })
    .sort((a, b) => a.name.localeCompare(b.name));
}

const HANDLER_KINDS: Record<string, Handler["kind"]> = {
  OnEvent: "event",
  Cron: "cron",
  Interval: "interval",
  Timeout: "timeout",
  Process: "queue",
  MessagePattern: "message",
  EventPattern: "message",
  SubscribeMessage: "websocket",
};

/** A decorator of the project's own that marks a handler, declared in atlas.config.json. */
export interface HandlerDecorator {
  decorator: string;
  kind: Handler["kind"];
  /** Method that does the work when the decorator sits on the class. */
  method: string;
}

export function deriveHandlers(
  index: ClassIndex,
  moduleOf: (className: string) => string | null,
  vocabulary: HandlerDecorator[] = [],
): Handler[] {
  const handlers: Handler[] = [];
  for (const cls of index.facts.classes) {
    // The project's own decorators first: on the class (one handler, its work method)
    // or on a method (one handler per decorated method).
    for (const word of vocabulary) {
      const common = { className: cls.name, moduleName: moduleOf(cls.name), file: cls.file, kind: word.kind };
      const onClass = cls.decorators.find((decorator) => decorator.name === word.decorator);
      if (onClass) {
        const method = cls.methods.find((candidate) => candidate.name === word.method);
        handlers.push({
          ...common,
          pattern: unquote(onClass.args) || "(default)",
          method: method?.name ?? word.method,
          line: method?.line ?? cls.line,
        });
      }
      for (const method of cls.methods) {
        const onMethod = method.decorators.find((decorator) => decorator.name === word.decorator);
        if (!onMethod) continue;
        handlers.push({ ...common, pattern: unquote(onMethod.args) || "(default)", method: method.name, line: method.line });
      }
    }
    const processor = cls.decorators.find((decorator) => decorator.name === "Processor");
    const queue = processor ? (firstString(processor.args, "name") ?? processor.args) : null;
    const base = { className: cls.name, moduleName: moduleOf(cls.name), file: cls.file };
    let explicitQueueHandler = false;

    for (const method of cls.methods) {
      for (const decorator of method.decorators) {
        const kind = HANDLER_KINDS[decorator.name];
        if (!kind) continue;
        let pattern = unquote(decorator.args) || "(default)";
        if (kind === "queue") {
          explicitQueueHandler = true;
          pattern = queue ? `${queue}${decorator.args ? `:${unquote(decorator.args)}` : ""}` : pattern;
        }
        handlers.push({ ...base, kind, pattern, method: method.name, line: method.line });
      }
    }
    // BullMQ style: @Processor("queue") on a class whose `process` method takes every job.
    const process = cls.methods.find((method) => method.name === "process");
    if (queue && process && !explicitQueueHandler) {
      handlers.push({ ...base, kind: "queue", pattern: queue, method: "process", line: process.line });
    }
  }
  return handlers.sort((a, b) => a.kind.localeCompare(b.kind) || a.pattern.localeCompare(b.pattern));
}

/** DTO-like classes named in route signatures, plus the classes their properties name (two levels). */
export function deriveShapes(index: ClassIndex, routes: { source: RouteSource | null }[]): Shape[] {
  const shapes = new Map<string, Shape>();
  const visit = (name: string, depth: number) => {
    if (shapes.has(name) || depth > 2) return;
    const cls = index.find(name);
    if (!cls || cls.properties.length === 0) return;
    if (hasDecorator(cls, "Injectable") || hasDecorator(cls, "Controller") || hasDecorator(cls, "Module")) return;
    shapes.set(name, {
      name: cls.name,
      file: cls.file,
      line: cls.line,
      extends: cls.extends,
      properties: cls.properties.map(({ name: property, type, optional, decorators }) => ({
        name: property,
        type,
        optional: optional || decorators.some((decorator) => decorator.name === "IsOptional"),
        decorators,
      })),
    });
    for (const property of cls.properties) for (const nested of typeNames(property.type)) visit(nested, depth + 1);
    if (cls.extends) for (const parent of typeNames(cls.extends)) visit(parent, depth + 1);
  };
  for (const route of routes) {
    if (!route.source) continue;
    for (const param of route.source.params) for (const name of typeNames(param.type)) visit(name, 0);
    for (const name of typeNames(route.source.returnType ?? "")) visit(name, 0);
    // Swagger response decorators often carry the real response type: `@ApiOkResponse({ type: UserDto })`.
    for (const decorator of route.source.decorators) {
      const typed = /\btype\s*:\s*\[?\s*([A-Z][A-Za-z0-9_]*)/.exec(decorator.args)?.[1];
      if (typed) visit(typed, 0);
    }
  }
  return [...shapes.values()].sort((a, b) => a.name.localeCompare(b.name));
}

export interface StaticGraph {
  modules: AppModule[];
  providers: AppProvider[];
  routes: AppRoute[];
}

/**
 * The module graph as the decorators describe it, for when the app cannot be loaded.
 * Less than what Nest knows: dynamic modules contribute nothing, library modules are names only,
 * and injection is inferred from constructor parameter types.
 */
export function deriveGraph(index: ClassIndex): StaticGraph {
  const { facts } = index;
  const moduleId = (name: string) => `static:module:${name}`;
  const appModuleNames = new Set(facts.modules.map((mod) => mod.name));
  const globalIds = facts.modules.filter((mod) => mod.global).map((mod) => moduleId(mod.name));

  const modules = new Map<string, AppModule>();
  const providers: AppProvider[] = [];
  const routes: AppRoute[] = [];

  for (const mod of facts.modules) {
    const packages = facts.packages.get(mod.file);
    for (const imported of mod.imports) {
      if (appModuleNames.has(imported) || modules.has(moduleId(imported))) continue;
      modules.set(moduleId(imported), {
        id: moduleId(imported),
        name: imported,
        origin: "library",
        file: null,
        line: null,
        package: packages?.get(imported) ?? null,
        global: false,
        dynamic: false,
        imports: [],
        declaredImports: null,
        reexports: [],
        providers: [],
        controllers: [],
      });
    }
  }

  for (const mod of facts.modules) {
    const id = moduleId(mod.name);
    const declared = [...new Set(mod.imports)];
    const appModule: AppModule = {
      id,
      name: mod.name,
      origin: "app",
      file: mod.file,
      line: mod.line,
      package: null,
      global: mod.global,
      dynamic: false,
      imports: [...new Set([...declared.map(moduleId), ...globalIds.filter((globalId) => globalId !== id)])],
      declaredImports: declared,
      reexports: mod.exports.filter((name) => appModuleNames.has(name) || modules.has(moduleId(name))),
      providers: [],
      controllers: [],
    };
    modules.set(id, appModule);
    const packages = facts.packages.get(mod.file);

    const add = (provider: Omit<AppProvider, "moduleId" | "moduleName" | "dependencies">) => {
      providers.push({ ...provider, moduleId: id, moduleName: mod.name, dependencies: [] });
      (provider.kind === "controller" ? appModule.controllers : appModule.providers).push(provider.id);
    };

    for (const declaration of mod.providers) {
      const className = declaration.useClass ?? (declaration.token ? null : declaration.name);
      const cls = className ? index.find(className) : undefined;
      const appWide = declaration.token ? APP_TOKENS[declaration.token] : undefined;
      const name = appWide && declaration.useClass ? declaration.useClass : declaration.name;
      const scope = /Scope\.(REQUEST|TRANSIENT)/.exec(
        cls?.decorators.find((decorator) => decorator.name === "Injectable")?.args ?? "",
      )?.[1] as "REQUEST" | "TRANSIENT" | undefined;
      const fromLibrary = className !== null && !cls;
      add({
        id: `static:provider:${mod.name}:${name}`,
        name,
        token: declaration.token && declaration.token !== name ? declaration.token : null,
        kind: "provider",
        enhancer:
          appWide ??
          cls?.implements.map((clause) => ENHANCER_INTERFACES[clause.replace(/<.*$/, "")]).find(Boolean) ??
          null,
        globalEnhancer: appWide !== undefined,
        origin: fromLibrary ? "library" : "app",
        file: cls?.file ?? null,
        line: cls?.line ?? null,
        package: fromLibrary ? (packages?.get(className) ?? null) : null,
        scope: scope ?? "DEFAULT",
        exported: mod.exports.includes(declaration.name),
        enhancers: [],
      });
    }

    for (const controllerName of mod.controllers) {
      const cls = index.find(controllerName);
      const controllerId = `static:controller:${mod.name}:${controllerName}`;
      const enhancers: AppProvider["enhancers"] = [];
      const collect = (decorators: Decorator[], method: string | null) => {
        for (const decorator of decorators) {
          const kind = ENHANCER_DECORATORS[decorator.name];
          if (!kind) continue;
          for (const name of classNamesIn(decorator.args)) enhancers.push({ name, kind, method });
        }
      };
      if (cls) {
        collect(cls.decorators, null);
        for (const method of cls.methods) collect(method.decorators, method.name);
      }
      add({
        id: controllerId,
        name: controllerName,
        token: null,
        kind: "controller",
        enhancer: null,
        globalEnhancer: false,
        origin: "app",
        file: cls?.file ?? null,
        line: cls?.line ?? null,
        package: null,
        scope: "DEFAULT",
        exported: false,
        enhancers,
      });
      for (const route of cls ? routesOfClass(cls) : []) {
        routes.push({
          id: `${route.method} ${route.path}`,
          method: route.method,
          path: route.path,
          controllerId,
          controller: controllerName,
          handler: route.handler,
          moduleName: mod.name,
          version: route.version,
          source: route.source,
        });
      }
    }
  }

  // Injection, inferred from constructor parameters: an @Inject token wins over the type.
  for (const provider of providers) {
    const cls = index.find(provider.name, provider.file);
    if (!cls) continue;
    cls.ctorParams.forEach((param, position) => {
      const inject = param.decorators.find((decorator) => decorator.name === "Inject");
      const wanted = inject
        ? (/\(\s*\)\s*=>\s*([A-Za-z0-9_]+)/.exec(inject.args)?.[1] ?? unquote(inject.args))
        : typeNames(param.type)[0];
      if (!wanted) return;
      const matches = (candidate: AppProvider) => candidate.name === wanted || candidate.token === wanted;
      const target =
        providers.find((candidate) => candidate.moduleId === provider.moduleId && matches(candidate)) ??
        providers.find((candidate) => candidate.kind === "provider" && matches(candidate));
      if (!target) return;
      provider.dependencies.push({
        id: target.id,
        name: target.name,
        moduleName: target.moduleName,
        via: "constructor",
        position,
      });
    });
  }

  return { modules: [...modules.values()], providers, routes };
}
