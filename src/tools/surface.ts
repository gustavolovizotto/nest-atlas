import { z } from "zod";
import { runCheck } from "../check/check";
import { renderCheck } from "../check/render";
import { appOverview } from "./app-overview";
import { configKeys, describeEntity, listEntities, listHandlers } from "./data";
import { howToUse, whoInjects } from "./dependencies";
import { describeModule } from "./describe-module";
import { describeRoute } from "./describe-route";
import { findProvider } from "./find-provider";
import { listModules } from "./list-modules";
import { listRoutes } from "./list-routes";
import { addNote, listNotes } from "./notes";
import { defineTool, matchModules, type Tool } from "./shared";

/**
 * The tools an agent sees. Few, on purpose: every tool definition is sent with every request,
 * so each one has to earn its tokens. The focused tools in this folder do the work; these
 * route to them.
 */

const overview: Tool = { ...appOverview, name: "overview", title: "App overview" };

const HTTP_METHOD = /^(GET|POST|PUT|PATCH|DELETE|OPTIONS|HEAD|ALL)\s+/i;

const describe = defineTool({
  name: "describe",
  title: "Describe a module, route, provider or entity",
  description:
    "Everything about one thing in the app, with the team's notes about it. A module: its providers, " +
    "exports, routes, who imports it and what it can inject. A route: handler, guards, parameters, body " +
    "and response fields with validators. A provider: where it lives, how to inject it, what it depends " +
    "on and who uses it. An entity: columns and relations. Use it before changing any of them.",
  input: {
    name: z
      .string()
      .min(1)
      .describe('What to describe: "UsersModule", "UsersService", "User", or a route as "POST /users". A prefix settles ambiguity: "module:", "provider:", "entity:", "route:".'),
  },
  run(map, { name }, context) {
    const prefixed = /^(module|provider|entity|route)\s*:\s*(.+)$/i.exec(name.trim());
    const kind = prefixed?.[1]?.toLowerCase();
    const target = (prefixed?.[2] ?? name).trim();

    const asRoute = () => {
      const method = HTTP_METHOD.exec(target)?.[1];
      return describeRoute.run(map, { path: target.replace(HTTP_METHOD, ""), method }, context);
    };
    if (kind === "route" || HTTP_METHOD.test(target) || target.startsWith("/")) return asRoute();
    if (kind === "module") return describeModule.run(map, { name: target }, context);
    if (kind === "entity") return describeEntity.run(map, { name: target }, context);
    if (kind === "provider") return findProvider.run(map, { query: target, limit: 3 }, context);

    const wanted = target.toLowerCase();
    if (matchModules(map, target).length > 0 && /module$/i.test(target)) return describeModule.run(map, { name: target }, context);
    if (map.providers.some((provider) => provider.origin !== "core" && provider.name.toLowerCase() === wanted)) {
      return findProvider.run(map, { query: target, limit: 3 }, context);
    }
    if (map.entities.some((entity) => entity.name.toLowerCase() === wanted)) return describeEntity.run(map, { name: target }, context);
    if (matchModules(map, target).length > 0) return describeModule.run(map, { name: target }, context);
    // Nothing by that exact name: the provider search suggests what is close.
    return findProvider.run(map, { query: target, limit: 5 }, context);
  },
});

const find = defineTool({
  name: "find",
  title: "Find providers by name",
  description:
    "Searches providers (services, repositories, guards, tokens) by part of their name or token. For each " +
    "match: where it lives, whether it is exported, exactly what to import to inject it, what it depends on " +
    "and who uses it. Use it before creating a class, to check that one does not already exist.",
  input: {
    query: z.string().min(1).describe('Part of a name, e.g. "mail" or "UsersService".'),
    limit: z.number().int().min(1).max(25).default(5),
  },
  run: (map, args, context) => findProvider.run(map, args, context),
});

const list = defineTool({
  name: "list",
  title: "List modules, routes, entities, handlers or config keys",
  description:
    "Lists one kind of thing in the app, with filters and paging. modules: where each lives and what it " +
    "imports. routes: handler, guards and the project's own decorators. entities: table and relations. " +
    "handlers: event listeners, scheduled jobs and queue consumers. config: environment variables the " +
    "code reads and where. Use it to see what exists before adding something.",
  input: {
    what: z.enum(["modules", "routes", "entities", "handlers", "config"]),
    text: z.string().optional().describe("Only items whose name, path, pattern or key contains this."),
    module: z.string().optional().describe("routes: only routes of this module."),
    method: z.string().optional().describe('routes: only this HTTP method, e.g. "GET".'),
    guarded: z.boolean().optional().describe("routes: true for routes with their own guard, false for routes without one."),
    limit: z.number().int().min(1).max(200).default(40),
    offset: z.number().int().min(0).default(0),
  },
  run(map, { what, text, module, method, guarded, limit, offset }, context) {
    switch (what) {
      case "modules":
        return listModules.run(map, { text, limit, offset }, context);
      case "routes":
        return listRoutes.run(map, { module, method, path: text, guarded, limit, offset }, context);
      case "entities":
        return listEntities.run(map, {}, context);
      case "handlers":
        return listHandlers.run(map, { pattern: text }, context);
      case "config":
        return configKeys.run(map, { query: text }, context);
    }
  },
});

const canInject: Tool = {
  ...howToUse,
  name: "can_inject",
  title: "Can a module inject a provider?",
};

const impact: Tool = {
  ...whoInjects,
  name: "impact",
  title: "What depends on a provider",
};

/** Runs the whole verification: it loads every app and profile itself instead of reading one map. */
export interface ProjectTool extends Tool {
  execute(args: unknown, root: string): Promise<string>;
}

const CheckInput = { app: z.string().optional().describe('Limit the check to one app or one "app/profile". Default: all of them.') };

export const check: ProjectTool = {
  name: "check",
  title: "Check the architecture",
  description:
    "Verifies the app: loads every app and profile to confirm NestJS can resolve all dependencies, and " +
    "applies the team's architecture rules (circular imports, layers, who may inject what, unregistered " +
    "handlers, duplicate registrations). Takes a second or two and needs no database. Run it after " +
    "changing modules, providers, constructors or imports, and fix what it reports before finishing: a " +
    "dependency error it finds is one the app would hit on its next start.",
  input: CheckInput,
  writes: false,
  run: () => "check runs against the project, not a single map.",
  async execute(args, root) {
    const { app } = z.object(CheckInput).parse(args ?? {});
    const result = await runCheck({ cwd: root, app });
    return renderCheck(result) + (result.passed ? "" : "\n\nThe check fails. Fix the items above and run it again.");
  },
};

export const TOOLS: Tool[] = [overview, find, describe, list, canInject, impact, check, addNote, listNotes];
