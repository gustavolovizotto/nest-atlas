import { z } from "zod";
import type { AppMap, AppModule, AppProvider, AppRoute, Decorator, Shape } from "../model/app-map";
import type { AtlasConfig } from "../config/config";
import { notesFor, type Note } from "../notes/store";

/**
 * A tool answers one question about the app, reading only the AppMap.
 * `run` returns plain text: it is what the agent reads, so every line has to earn its tokens.
 */
/** What a tool knows besides the map: where the project is and the team's notes about it. */
export interface ToolContext {
  /** Absolute project root; empty when a tool is run on a map alone. */
  root: string;
  notes: Note[];
  /** The project's atlas.config.json, when the tool runs inside the server. */
  config?: AtlasConfig;
  /** Labels of every app and profile the project declares. */
  targets?: string[];
}

const NO_CONTEXT: ToolContext = { root: "", notes: [] };

export interface Tool {
  name: string;
  title: string;
  description: string;
  input: z.ZodRawShape;
  /** True for the few tools that write to the project. Everything else is read-only. */
  writes: boolean;
  run(map: AppMap, args: unknown, context?: ToolContext): string;
}

export function defineTool<Shape extends z.ZodRawShape>(tool: {
  name: string;
  title: string;
  description: string;
  input: Shape;
  writes?: boolean;
  run(map: AppMap, args: z.infer<z.ZodObject<Shape>>, context: ToolContext): string;
}): Tool {
  const schema = z.object(tool.input);
  return {
    ...tool,
    writes: tool.writes ?? false,
    run: (map, args, context) => tool.run(map, schema.parse(args ?? {}), context ?? NO_CONTEXT),
  };
}

const MAX_NOTE_CHARS = 600;

/**
 * The team's notes anchored to the given things, as a section to append to an answer.
 * Empty when there are none, so answers about undocumented parts stay as short as before.
 */
export function noteLines(context: ToolContext, anchors: string[]): string[] {
  const notes = notesFor(context.notes, anchors);
  if (notes.length === 0) return [];
  const lines = ["", `Team notes (${notes.length}), written by people and agents who worked on this:`];
  for (const note of notes) {
    const body =
      note.body.length > MAX_NOTE_CHARS
        ? `${note.body.slice(0, MAX_NOTE_CHARS).trimEnd()}… (full text in ${note.file})`
        : note.body;
    lines.push(`- ${note.title}${note.created ? ` [${note.created}]` : ""}`);
    for (const line of body.split("\n")) lines.push(`    ${line}`);
  }
  return lines;
}

/** One line pointing at notes on things inside a module, so the agent knows to ask for them. */
export function nestedNoteHint(context: ToolContext, anchors: string[]): string[] {
  const notes = notesFor(context.notes, anchors);
  if (notes.length === 0) return [];
  const where = [...new Set(notes.map((note) => note.anchor))].slice(0, 6).join(", ");
  return ["", `There are also ${plural(notes.length, "note")} on things inside it (${where}): ask about those to read them.`];
}

/** Where a module or provider lives, in the shortest useful form. */
export function where(item: {
  origin: string;
  file: string | null;
  line?: number | null;
  package: string | null;
}): string {
  if (item.origin === "app") return item.file ? at(item.file, item.line) : "file unknown";
  if (item.origin === "core") return "NestJS core";
  return item.package ?? "library";
}

/** `file:line`, the form editors and agents can jump to. */
export const at = (file: string, line?: number | null) => (line ? `${file}:${line}` : file);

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

/**
 * Modules a module imports by declaration, as opposed to the global modules it merely sees.
 * Read from the @Module decorator when the source is available; otherwise approximated by
 * leaving global and core modules out.
 */
export function declaredImports(map: AppMap, mod: AppModule): AppModule[] {
  const byId = moduleIndex(map);
  const visible = mod.imports
    .map((id) => byId.get(id))
    .filter((imported): imported is AppModule => Boolean(imported));
  if (mod.declaredImports) {
    const declared = new Set(mod.declaredImports);
    return visible.filter((imported) => declared.has(imported.name));
  }
  return visible.filter((imported) => !imported.global && imported.origin !== "core");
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

const isSwagger = (decorator: Decorator) => decorator.name.startsWith("Api");
const ENHANCER_DECORATORS = new Set(["UseGuards", "UsePipes", "UseInterceptors", "UseFilters"]);

export const showDecorator = (decorator: Decorator) =>
  `@${decorator.name}${decorator.args ? `(${decorator.args})` : ""}`;

/**
 * Decorators worth a line in an answer: the app's own (@Public, @Roles, @RequirePermission...).
 * Swagger ones describe documentation, and @Use* ones are already reported as enhancers.
 */
export const meaningfulDecorators = <T extends Decorator>(decorators: T[]) =>
  decorators.filter((decorator) => !isSwagger(decorator) && !ENHANCER_DECORATORS.has(decorator.name));

/** A DTO or entity-like class, one property per line with its validators. */
export function renderShape(shape: Shape, indent = "  "): string[] {
  const lines = [
    `${shape.name} (${at(shape.file, shape.line)})${shape.extends ? ` extends ${shape.extends}` : ""}`,
  ];
  for (const property of shape.properties) {
    const validators = meaningfulDecorators(property.decorators).map(showDecorator).join(" ");
    lines.push(
      `${indent}${property.name}${property.optional ? "?" : ""}: ${property.type}${validators ? `  ${validators}` : ""}`,
    );
  }
  if (shape.properties.length === 0) lines.push(`${indent}(no own properties)`);
  return lines;
}

/** Says how much to trust the wiring in an answer. Empty when Nest itself reported the graph. */
export function engineNote(map: AppMap): string[] {
  if (map.engine.probe) {
    return map.engine.probe.initError
      ? [
          `Warning: the app reported an error while initializing, so this may be partial: ${map.engine.probe.initError}`,
        ]
      : [];
  }
  return [
    `Note: the app could not be loaded (${map.engine.probeFailure?.message ?? "unknown reason"}), so this was read from the source alone. ` +
      "Modules, providers and routes come from the decorators; what dynamic modules and libraries register at runtime is missing.",
  ];
}

/** What main.ts sets on the app, or why that is unknown. */
export function bootstrapLines(map: AppMap): string[] {
  const bootstrap = map.bootstrap;
  if (!bootstrap) {
    return [
      "Not visible here: anything set up in main.ts (global prefix, versioning, app.useGlobalPipes/Guards/Filters).",
    ];
  }
  const facts = [
    bootstrap.globalPrefix ? `global prefix "${bootstrap.globalPrefix}" (prepend it to every route path)` : null,
    bootstrap.versioning ? `versioning ${bootstrap.versioning}` : null,
    bootstrap.globalPipes.length ? `global pipes: ${bootstrap.globalPipes.join(", ")}` : null,
    bootstrap.globalGuards.length ? `global guards: ${bootstrap.globalGuards.join(", ")}` : null,
    bootstrap.globalInterceptors.length
      ? `global interceptors: ${bootstrap.globalInterceptors.join(", ")}`
      : null,
    bootstrap.globalFilters.length ? `global filters: ${bootstrap.globalFilters.join(", ")}` : null,
    bootstrap.cors ? "CORS enabled" : null,
  ].filter(Boolean);
  return [
    `Set in ${bootstrap.file}: ${facts.length ? facts.join("; ") : "nothing that changes routing or enhancers"}.`,
  ];
}
