import { z } from "zod";
import type { Entity } from "../model/app-map";
import { at, defineTool, noteLines, plural, showDecorator, suggest } from "./shared";

const NO_SOURCE = "The source could not be read, so this is unknown.";

const relationTarget = (column: Entity["columns"][number]) =>
  /=>\s*([A-Z][A-Za-z0-9_]*)/.exec(column.decorator.args)?.[1] ?? null;

export const listEntities = defineTool({
  name: "list_entities",
  title: "List entities",
  description:
    "Lists the database entities declared in this app (TypeORM or MikroORM @Entity classes) with table name, " +
    "column count and relations. Use it to learn the data model before writing a query or a migration.",
  input: {},
  run(map) {
    if (!map.engine.static) return NO_SOURCE;
    if (map.entities.length === 0) return "No @Entity classes found. TypeORM and MikroORM entities are recognized.";
    const lines = [`${plural(map.entities.length, "entity", "entities")}:`];
    for (const entity of map.entities) {
      const relations = entity.columns
        .filter((column) => column.kind === "relation")
        .map((column) => `${column.name} -> ${relationTarget(column) ?? column.type}`);
      lines.push(
        `- ${entity.name}${entity.table ? ` (table "${entity.table}")` : ""}, ${at(entity.file, entity.line)}: ` +
          `${plural(entity.columns.length, "column")}` +
          (relations.length ? `; relations: ${relations.join(", ")}` : ""),
      );
    }
    lines.push("", "Use describe for the columns of one entity.");
    return lines.join("\n");
  },
});

export const describeEntity = defineTool({
  name: "describe_entity",
  title: "Describe an entity",
  description:
    "Columns, primary key and relations of one entity, each with its TypeScript type and the " +
    "options given to its decorator, including columns inherited from a base class.",
  input: {
    name: z.string().min(1).describe('Entity class name, e.g. "User".'),
  },
  run(map, { name }, context) {
    if (!map.engine.static) return NO_SOURCE;
    const wanted = name.trim().toLowerCase();
    const entity =
      map.entities.find((candidate) => candidate.name.toLowerCase() === wanted) ??
      map.entities.find((candidate) => candidate.table?.toLowerCase() === wanted);
    if (!entity) {
      const close = suggest(map.entities.map((candidate) => candidate.name), name);
      return `No entity named "${name}".` + (close.length ? ` Did you mean: ${close.join(", ")}?` : " Use list with what: entities.");
    }
    const lines = [
      `${entity.name}${entity.table ? ` (table "${entity.table}")` : ""}, ${at(entity.file, entity.line)}` +
        (entity.extends ? `, extends ${entity.extends}` : ""),
    ];
    for (const kind of ["primary", "column", "date", "relation"] as const) {
      const columns = entity.columns.filter((column) => column.kind === kind);
      if (columns.length === 0) continue;
      const titles = { primary: "Primary key", column: "Columns", date: "Timestamps", relation: "Relations" };
      lines.push("", `${titles[kind]}:`);
      for (const column of columns) {
        lines.push(
          `  ${column.name}: ${column.type}  ${showDecorator(column.decorator)}` +
            (column.inheritedFrom ? `  [from ${column.inheritedFrom}]` : ""),
        );
      }
    }
    if (entity.columns.length === 0) lines.push("", "No decorated columns found.");
    lines.push(...noteLines(context, ["entity:" + entity.name]));
    return lines.join("\n");
  },
});

export const listHandlers = defineTool({
  name: "list_handlers",
  title: "List event, job and message handlers",
  description:
    "Lists what runs outside HTTP requests: event listeners (@OnEvent), scheduled jobs (@Cron, " +
    "@Interval, @Timeout), queue processors (@Processor/@Process) and message or websocket handlers. " +
    "Use it to find what reacts to an event or to check that a job or listener already exists.",
  input: {
    kind: z
      .enum(["event", "cron", "interval", "timeout", "queue", "message", "websocket"])
      .optional()
      .describe("Only handlers of this kind."),
    pattern: z.string().optional().describe('Only handlers whose event/queue/pattern contains this text, e.g. "user.".'),
  },
  run(map, { kind, pattern }) {
    if (!map.engine.static) return NO_SOURCE;
    const fragment = pattern?.toLowerCase();
    const handlers = map.handlers.filter(
      (handler) => (!kind || handler.kind === kind) && (!fragment || handler.pattern.toLowerCase().includes(fragment)),
    );
    if (handlers.length === 0) {
      return map.handlers.length === 0
        ? "No event listeners, scheduled jobs, queue processors or message handlers found."
        : "No handlers match.";
    }
    const lines = [`${plural(handlers.length, "handler")}:`];
    for (const handler of handlers) {
      lines.push(
        `- ${handler.kind} "${handler.pattern}" -> ${handler.className}.${handler.method}` +
          `${handler.moduleName ? ` [${handler.moduleName}]` : ""} (${at(handler.file, handler.line)})`,
      );
    }
    lines.push("", "Emitters are not listed: search the source for the event or queue name to find who triggers these.");
    return lines.join("\n");
  },
});

export const configKeys = defineTool({
  name: "config_keys",
  title: "List configuration keys",
  description:
    "Lists the environment variables and config keys the app reads (process.env.X and " +
    "ConfigService.get(\"X\")) with every file:line that reads them. Names only, never values. " +
    "Use it to learn what must be set to run the app, or before adding a new variable.",
  input: {
    query: z.string().optional().describe('Only keys containing this text, e.g. "DB_".'),
  },
  run(map, { query }) {
    if (!map.engine.static) return NO_SOURCE;
    const fragment = query?.toLowerCase();
    const keys = map.configKeys.filter((entry) => !fragment || entry.key.toLowerCase().includes(fragment));
    if (keys.length === 0) return map.configKeys.length === 0 ? "No environment variables or config keys are read in the source." : "No keys match.";
    const lines = [`${plural(keys.length, "key")} read by the app (names only):`];
    for (const entry of keys) {
      const uses = entry.uses.slice(0, 4).map((use) => at(use.file, use.line));
      const more = entry.uses.length - uses.length;
      lines.push(`- ${entry.key}: ${uses.join(", ")}${more > 0 ? `, and ${more} more` : ""}`);
    }
    lines.push("", "Keys read through a computed name or a validated config object are not detected.");
    return lines.join("\n");
  },
});
