import { z } from "zod";
import type { AppMap, AppProvider } from "../model/app-map";
import { defineTool, dependentsOf, importersOf, list, moduleIndex, noteLines, plural, where } from "./shared";

const MAX_DEPENDENTS = 10;

function rank(provider: AppProvider, query: string): number {
  const name = provider.name.toLowerCase();
  const token = provider.token?.toLowerCase() ?? "";
  const match = name === query ? 0 : name.startsWith(query) ? 1 : name.includes(query) ? 2 : token.includes(query) ? 3 : -1;
  if (match === -1) return -1;
  // The app's own code first: that is almost always what is being looked for.
  return match + (provider.origin === "app" ? 0 : 10);
}

function howToInject(map: AppMap, provider: AppProvider): string {
  if (provider.kind === "controller") return "controller: handles routes, not meant to be injected";
  if (provider.kind !== "provider") {
    return `attached with a @Use... decorator inside ${provider.moduleName}; not listed in any module's providers, so it cannot be injected`;
  }
  const owner = moduleIndex(map).get(provider.moduleId);
  if (provider.globalEnhancer) {
    return `registered app-wide as ${provider.enhancer ?? "an enhancer"} in ${provider.moduleName}; nothing to import`;
  }
  if (!provider.exported) {
    return `not exported: injectable only inside ${provider.moduleName}. To use it elsewhere, add it to that module's exports`;
  }
  if (owner?.global) return `exported by global module ${provider.moduleName}: injectable anywhere, no import needed`;
  if (owner?.dynamic && owner.origin !== "app") {
    // forFeature()/register() create one module instance per call site; its providers reach only
    // the modules that made that call.
    const users = [...new Set(importersOf(map, owner).map((mod) => mod.name))];
    return (
      `provided by the ${provider.moduleName} registration imported in ${list(users, "no module")}: injectable there. ` +
      `Elsewhere, add your own ${provider.moduleName} registration to that module's imports`
    );
  }
  return `exported: add ${provider.moduleName} to your module's imports to inject it`;
}

function describe(map: AppMap, provider: AppProvider): string[] {
  const kind = provider.enhancer ?? provider.kind;
  const lines = [`${provider.name}: ${kind} in ${provider.moduleName} (${where(provider)})`];
  if (provider.token) lines.push(`  injection token: ${provider.token}`);
  if (provider.scope !== "DEFAULT") lines.push(`  scope: ${provider.scope}`);
  lines.push(`  use: ${howToInject(map, provider)}`);
  lines.push(`  depends on: ${list(provider.dependencies.map((dep) => dep.name))}`);

  // A guard registered app-wide and also used through @UseGuards is two nodes in Nest's graph.
  const dependents = [
    ...new Set(
      dependentsOf(map, provider).map((dep) =>
        dep.moduleId === provider.moduleId ? dep.name : `${dep.name} (${dep.moduleName})`,
      ),
    ),
  ];
  const shown = dependents.slice(0, MAX_DEPENDENTS);
  const more = dependents.length - shown.length;
  lines.push(`  used by: ${list(shown, "nothing")}${more > 0 ? `, and ${more} more` : ""}`);
  return lines;
}

export const findProvider = defineTool({
  name: "find_provider",
  title: "Find a provider",
  description:
    "Finds providers (services, repositories, guards, tokens...) by name or injection token and says " +
    "where each lives, whether it is exported, what to import to inject it, what it depends on and " +
    "who uses it. Use it before creating a service to check one does not already exist, and before " +
    "injecting something to learn which module to import.",
  input: {
    query: z.string().min(1).describe('Name or part of it, e.g. "UsersService" or "mail".'),
    limit: z.number().int().min(1).max(25).default(5).describe("Maximum providers to return."),
  },
  run(map, { query, limit }, context) {
    const wanted = query.trim().toLowerCase();
    // A class used through @UseGuards and also listed in `providers` appears twice in Nest's graph;
    // keep the declared one.
    const declared = new Set(
      map.providers.filter((p) => p.kind === "provider").map((p) => `${p.moduleId}:${p.name}`),
    );
    const ranked = map.providers
      .filter((provider) => provider.origin !== "core")
      .filter((p) => p.kind === "provider" || p.kind === "controller" || !declared.has(`${p.moduleId}:${p.name}`))
      .map((provider) => ({ provider, score: rank(provider, wanted) }))
      .filter((entry) => entry.score >= 0)
      .sort((a, b) => a.score - b.score || a.provider.name.localeCompare(b.provider.name));

    if (ranked.length === 0) {
      return `No provider matches "${query}". Nothing with that name is registered in any module of this app.`;
    }
    const shown = ranked.slice(0, limit);
    const lines = [
      ranked.length === shown.length
        ? `${plural(ranked.length, "match", "matches")} for "${query}":`
        : `${ranked.length} matches for "${query}", showing the ${shown.length} closest:`,
    ];
    for (const { provider } of shown) {
      lines.push("", ...describe(map, provider), ...noteLines(context, ["provider:" + provider.name]));
    }
    return lines.join("\n");
  },
});
