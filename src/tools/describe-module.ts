import { z } from "zod";
import type { AppMap, AppModule, AppProvider } from "../model/app-map";
import {
  at,
  controllersOf,
  declaredImports,
  defineTool,
  globalModules,
  importersOf,
  list,
  matchModules,
  providersOf,
  routeEnhancers,
  routesOf,
  suggest,
  where,
  nestedNoteHint,
  noteLines,
  type ToolContext,
} from "./shared";

const MAX_EXPORTS_PER_IMPORT = 12;

function providerLine(provider: AppProvider): string {
  const tags = [
    provider.exported ? "exported" : "internal to this module",
    provider.enhancer,
    provider.globalEnhancer ? "applies app-wide" : null,
    provider.scope !== "DEFAULT" ? `${provider.scope.toLowerCase()}-scoped` : null,
  ].filter(Boolean);
  const location = provider.origin === "app" && provider.file ? ` (${at(provider.file, provider.line)})` : "";
  return `- ${provider.name}${location}: ${tags.join(", ")}`;
}

function describe(map: AppMap, mod: AppModule, context: ToolContext): string {
  const flags = [mod.global ? "global" : null, mod.dynamic ? "dynamic" : null].filter(Boolean);
  const lines = [`${mod.name} (${where(mod)})${flags.length ? ` [${flags.join(", ")}]` : ""}`];

  const importers = importersOf(map, mod).filter((other) => other.origin !== "core");
  lines.push(
    mod.global
      ? "Imported by: every module (it is global)"
      : `Imported by: ${list([...new Set(importers.map((other) => other.name))], "nobody")}`,
  );
  if (mod.reexports.length > 0) lines.push(`Re-exports modules: ${list(mod.reexports)}`);

  const providers = providersOf(map, mod);
  lines.push("", `Providers (${providers.length}):`);
  if (providers.length === 0) lines.push("  none");
  for (const provider of providers) lines.push(providerLine(provider));

  const controllers = controllersOf(map, mod);
  if (controllers.length > 0) {
    lines.push("", `Controllers (${controllers.length}):`);
    for (const controller of controllers) {
      lines.push(`- ${controller.name}${controller.file ? ` (${at(controller.file, controller.line)})` : ""}`);
      for (const route of routesOf(map, controller)) {
        const enhancers = routeEnhancers(map, route).map((e) => `${e.kind} ${e.name}`);
        lines.push(
          `    ${route.method} ${route.path} -> ${route.handler}` +
            (enhancers.length ? `  [${enhancers.join(", ")}]` : ""),
        );
      }
    }
  }

  const imports = declaredImports(map, mod);
  lines.push("", "Injectable here from imported modules:");
  if (imports.length === 0) lines.push("  nothing (no imports)");
  for (const imported of imports) {
    const exported = providersOf(map, imported)
      .filter((provider) => provider.exported)
      .map((provider) => provider.name);
    const shown = exported.slice(0, MAX_EXPORTS_PER_IMPORT);
    const more = exported.length - shown.length;
    lines.push(
      `- from ${imported.name} (${where(imported)}): ${list(shown, "nothing exported")}` +
        (more > 0 ? `, and ${more} more` : ""),
    );
  }

  const globals = globalModules(map).filter((other) => other.id !== mod.id);
  if (globals.length > 0) {
    lines.push(`- from global modules, no import needed: ${list([...new Set(globals.map((g) => g.name))])}`);
  }
  const inside = [
    ...providers.map((provider) => "provider:" + provider.name),
    ...controllers.map((controller) => "provider:" + controller.name),
    ...controllers.flatMap((controller) => routesOf(map, controller).map((route) => "route:" + route.id)),
  ];
  lines.push(...noteLines(context, ["module:" + mod.name]), ...nestedNoteHint(context, inside));
  return lines.join("\n");
}

export const describeModule = defineTool({
  name: "describe_module",
  title: "Describe a module",
  description:
    "Everything about one module of this NestJS app: its providers and which are exported, its " +
    "controllers and routes, who imports it, and what it can inject from the modules it imports. " +
    "Use it before adding a provider, route or dependency to a module.",
  input: {
    name: z.string().min(1).describe('Module name, e.g. "UsersModule" ("users" also works).'),
  },
  run(map, { name }, context) {
    const matches = matchModules(map, name);
    if (matches.length === 0) {
      const names = map.modules.filter((mod) => mod.origin !== "core").map((mod) => mod.name);
      const close = suggest(names, name);
      return (
        `No module named "${name}".` +
        (close.length ? ` Did you mean: ${close.join(", ")}?` : " Use list with what: modules to see what exists.")
      );
    }
    if (matches.length === 1 && matches[0]) return describe(map, matches[0], context);

    // Several instances share a name: typical of forFeature()/register() dynamic modules.
    const lines = [`${matches.length} modules are named ${matches[0]?.name}; each is a separate instance:`];
    for (const [index, mod] of matches.entries()) {
      lines.push("", `--- instance ${index + 1} ---`, describe(map, mod, context));
    }
    return lines.join("\n");
  },
});
