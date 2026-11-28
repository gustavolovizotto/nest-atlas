import { z } from "zod";
import type { AppMap, AppRoute } from "../model/app-map";
import {
  appWideEnhancers,
  at,
  bootstrapLines,
  defineTool,
  engineNote,
  meaningfulDecorators,
  renderShape,
  routeEnhancers,
  showDecorator,
  noteLines,
} from "./shared";

const MAX_MATCHES = 5;
const typeNames = (type: string) => type.match(/\b[A-Z][A-Za-z0-9_]*\b/g) ?? [];

/** Class the route answers with: the declared return type, or the type given to a Swagger response decorator. */
function responseTypes(route: AppRoute): string[] {
  const names = new Set(typeNames(route.source?.returnType ?? ""));
  for (const decorator of route.source?.decorators ?? []) {
    if (decorator.on !== "handler" || !/^Api.*Response$/.test(decorator.name)) continue;
    const typed = /\btype\s*:\s*\[?\s*([A-Z][A-Za-z0-9_]*)/.exec(decorator.args)?.[1];
    if (typed && /^Api(Ok|Created|Accepted|Default)?Response$/.test(decorator.name)) names.add(typed);
  }
  return [...names];
}

function describe(map: AppMap, route: AppRoute): string[] {
  const shapes = new Map(map.shapes.map((shape) => [shape.name, shape]));
  const controller = map.providers.find((provider) => provider.id === route.controllerId);
  const source = route.source;
  const location = source ? at(source.file, source.line) : (controller?.file ?? "file unknown");
  const lines = [
    `${route.method} ${route.path}${route.version ? ` (version ${route.version})` : ""}`,
    `Handled by ${route.controller}.${route.handler} in ${route.moduleName} (${location})`,
  ];

  const enhancers = [
    ...appWideEnhancers(map).map((e) => `${e.enhancer ?? "enhancer"} ${e.name} (app-wide)`),
    ...routeEnhancers(map, route).map((e) => `${e.kind} ${e.name}`),
  ];
  lines.push(`Runs through: ${enhancers.length ? enhancers.join(", ") : "no guards, pipes, interceptors or filters"}`);

  if (!source) {
    lines.push("", "The handler's source could not be read, so parameters and types are unknown.");
    return lines;
  }

  const onHandler = meaningfulDecorators(source.decorators.filter((d) => d.on === "handler"));
  const onController = meaningfulDecorators(source.decorators.filter((d) => d.on === "controller"));
  if (onHandler.length > 0) lines.push(`Decorators on the handler: ${onHandler.map(showDecorator).join(" ")}`);
  if (onController.length > 0) lines.push(`Decorators on the controller: ${onController.map(showDecorator).join(" ")}`);

  lines.push("", "Parameters:");
  if (source.params.length === 0) lines.push("  none");
  for (const param of source.params) {
    lines.push(`  ${param.source}${param.key ? `("${param.key}")` : ""} ${param.name}: ${param.type}`);
  }

  const responses = responseTypes(route);
  lines.push("", `Returns: ${source.returnType ?? (responses.length ? responses.join(" | ") : "not declared")}`);

  const inputTypes = source.params
    .filter((param) => ["body", "query"].includes(param.source))
    .flatMap((param) => typeNames(param.type));
  const shown = new Set<string>();
  const show = (title: string, names: string[]) => {
    for (const name of names) {
      const shape = shapes.get(name);
      if (!shape || shown.has(name)) continue;
      shown.add(name);
      lines.push("", `${title}:`, ...renderShape(shape, "    ").map((line, i) => (i === 0 ? `  ${line}` : line)));
    }
  };
  show("Input", inputTypes);
  show("Response", responses);
  return lines;
}

export const describeRoute = defineTool({
  name: "describe_route",
  title: "Describe a route",
  description:
    "Everything about one HTTP route: the handler and its file:line, what guards/pipes/interceptors/filters " +
    "it runs through, the app's own decorators on it (@Public, @Roles...), its parameters, and the fields " +
    "and validators of its body and response DTOs. Use it before changing an endpoint or calling it from a client.",
  input: {
    path: z.string().min(1).describe('Route path or a fragment of it, e.g. "/users/:id" or "users".'),
    method: z.string().optional().describe('HTTP method, to tell apart routes sharing a path, e.g. "POST".'),
  },
  run(map, { path, method }, context) {
    const wanted = path.toLowerCase().replace(/\/$/, "") || "/";
    const wantedMethod = method?.toUpperCase();
    const byMethod = map.routes.filter((route) => !wantedMethod || route.method === wantedMethod);
    const exact = byMethod.filter((route) => route.path.toLowerCase() === wanted);
    const matches = exact.length > 0 ? exact : byMethod.filter((route) => route.path.toLowerCase().includes(wanted));

    if (matches.length === 0) {
      return `No route matches ${wantedMethod ? `${wantedMethod} ` : ""}"${path}". Use list_routes to see what exists.`;
    }
    if (matches.length > MAX_MATCHES) {
      return [
        `${matches.length} routes match "${path}". Narrow it down with the full path or a method:`,
        ...matches.map((route) => `  ${route.method} ${route.path}`),
      ].join("\n");
    }
    const lines: string[] = [];
    for (const [index, route] of matches.entries()) {
      if (index > 0) lines.push("", "-----", "");
      lines.push(...describe(map, route), ...noteLines(context, ["route:" + route.id, "provider:" + route.controller]));
    }
    lines.push("", ...bootstrapLines(map), ...engineNote(map));
    return lines.join("\n");
  },
});
