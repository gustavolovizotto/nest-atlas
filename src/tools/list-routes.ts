import { z } from "zod";
import type { AppRoute } from "../model/app-map";
import {
  appWideEnhancers,
  at,
  bootstrapLines,
  defineTool,
  engineNote,
  matchModules,
  meaningfulDecorators,
  plural,
  routeEnhancers,
  showDecorator,
  suggest,
} from "./shared";

export const listRoutes = defineTool({
  name: "list_routes",
  title: "List HTTP routes",
  description:
    "Lists the HTTP routes Nest registered, with the controller method that handles each and the " +
    "guards/pipes/interceptors/filters attached to it. Filter by module, HTTP method, path fragment, " +
    "or by whether a route has its own guard. Use it to find where an endpoint is handled or to check " +
    "whether a route already exists before adding one.",
  input: {
    module: z.string().optional().describe('Only routes of this module, e.g. "UsersModule".'),
    method: z.string().optional().describe('Only this HTTP method, e.g. "GET".'),
    path: z.string().optional().describe('Only routes whose path contains this text, e.g. "/users".'),
    guarded: z
      .boolean()
      .optional()
      .describe(
        "true: only routes with a guard declared on the controller or handler. false: only routes without one. " +
          "App-wide guards are not counted; they are listed at the top.",
      ),
    limit: z.number().int().min(1).max(200).default(50).describe("Maximum routes to return."),
    offset: z.number().int().min(0).default(0).describe("Routes to skip, for paging."),
  },
  run(map, { module, method, path, guarded, limit, offset }) {
    let moduleNames: Set<string> | null = null;
    if (module) {
      const matches = matchModules(map, module);
      if (matches.length === 0) {
        const close = suggest(map.modules.map((mod) => mod.name), module);
        return `No module named "${module}".` + (close.length ? ` Did you mean: ${close.join(", ")}?` : "");
      }
      moduleNames = new Set(matches.map((mod) => mod.name));
    }

    const hasOwnGuard = (route: AppRoute) =>
      routeEnhancers(map, route).some((enhancer) => enhancer.kind === "guard");
    const wantedMethod = method?.toUpperCase();
    const fragment = path?.toLowerCase();

    const matching = map.routes
      .filter(
        (route) =>
          (!moduleNames || moduleNames.has(route.moduleName)) &&
          (!wantedMethod || route.method === wantedMethod) &&
          (!fragment || route.path.toLowerCase().includes(fragment)) &&
          (guarded === undefined || hasOwnGuard(route) === guarded),
      )
      // One block per controller, even when its paths do not share a prefix.
      .sort(
        (a, b) =>
          a.moduleName.localeCompare(b.moduleName) ||
          a.controller.localeCompare(b.controller) ||
          a.path.localeCompare(b.path) ||
          a.method.localeCompare(b.method),
      );
    if (matching.length === 0) return "No routes match.";

    const page = matching.slice(offset, offset + limit);
    const lines = [
      matching.length === page.length
        ? `${plural(matching.length, "route")}:`
        : `${plural(matching.length, "route")}, showing ${offset + 1}-${offset + page.length}:`,
    ];

    const controllerFile = new Map(
      map.providers.map((provider) => [provider.id, provider.file ? at(provider.file, provider.line) : null]),
    );
    let currentController = "";
    for (const route of page) {
      if (route.controllerId !== currentController) {
        currentController = route.controllerId;
        const file = controllerFile.get(route.controllerId);
        lines.push("", `${route.controller} [${route.moduleName}]${file ? ` (${file})` : ""}`);
      }
      const enhancers = [
        ...routeEnhancers(map, route).map((e) => `${e.kind} ${e.name}`),
        ...meaningfulDecorators((route.source?.decorators ?? []).filter((d) => d.on === "handler")).map(
          showDecorator,
        ),
      ];
      lines.push(
        `  ${route.method} ${route.path} -> ${route.handler}` +
          (route.version ? `  v${route.version}` : "") +
          (enhancers.length ? `  [${enhancers.join(", ")}]` : ""),
      );
    }

    const appWide = appWideEnhancers(map).map((e) => `${e.enhancer ?? "enhancer"} ${e.name}`);
    lines.push(
      "",
      appWide.length
        ? `Applied to every route by the app: ${appWide.join(", ")}.`
        : "No app-wide guards, pipes, interceptors or filters are registered through modules.",
      ...bootstrapLines(map),
      "Use describe with the route, such as POST /users, for its parameters, body and response types.",
      ...engineNote(map),
    );
    if (offset + page.length < matching.length) {
      lines.push(`More routes available: call again with offset ${offset + page.length}.`);
    }
    return lines.join("\n");
  },
});
