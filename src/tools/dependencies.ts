import { z } from "zod";
import type { AppMap, AppModule, AppProvider } from "../model/app-map";
import {
  declaredImports,
  defineTool,
  dependentsOf,
  engineNote,
  isDeclaredProvider,
  matchModules,
  moduleIndex,
  noteLines,
  suggest,
  where,
} from "./shared";

const MAX_TREE_LINES = 60;

/** Providers by exact name or token, the app's own first; controllers included so they can be asked about. */
function findExact(map: AppMap, name: string): AppProvider[] {
  const wanted = name.trim().toLowerCase();
  const matches = map.providers.filter(
    (provider) =>
      (isDeclaredProvider(provider) || provider.kind === "controller") &&
      (provider.name.toLowerCase() === wanted || provider.token?.toLowerCase() === wanted),
  );
  const own = matches.filter((provider) => provider.origin === "app");
  return own.length > 0 ? own : matches;
}

function notFound(map: AppMap, name: string): string {
  const close = suggest(
    map.providers.filter((provider) => provider.origin !== "core").map((provider) => provider.name),
    name,
  );
  return `No provider named "${name}".` + (close.length ? ` Did you mean: ${close.join(", ")}?` : " Use find_provider to search.");
}

function tree(
  root: AppProvider,
  next: (provider: AppProvider) => AppProvider[],
  depth: number,
): string[] {
  const lines: string[] = [];
  const walk = (provider: AppProvider, level: number, path: Set<string>) => {
    for (const child of next(provider)) {
      if (lines.length >= MAX_TREE_LINES) return;
      const label = `${"  ".repeat(level)}- ${child.name} (${child.moduleName})`;
      if (path.has(child.id)) {
        lines.push(`${label}  [circular]`);
        continue;
      }
      lines.push(label);
      if (level + 1 < depth) walk(child, level + 1, new Set([...path, child.id]));
    }
  };
  walk(root, 0, new Set([root.id]));
  if (lines.length >= MAX_TREE_LINES) lines.push("  ... (cut: lower the depth to see less)");
  return lines.length > 0 ? lines : ["  nothing"];
}

export const whoInjects = defineTool({
  name: "who_injects",
  title: "Who injects a provider",
  description:
    "Dependency tree around one provider, in both directions: everything that depends on it " +
    "(what breaks or must be retested if you change it) and everything it depends on. " +
    "Follows the chain several levels deep and marks circular dependencies.",
  input: {
    name: z.string().min(1).describe('Exact provider name or token, e.g. "UsersService".'),
    depth: z.number().int().min(1).max(5).default(2).describe("How many levels to follow in each direction."),
  },
  run(map, { name, depth }, context) {
    const matches = findExact(map, name);
    const provider = matches[0];
    if (!provider) return notFound(map, name);

    const byId = new Map(map.providers.map((candidate) => [candidate.id, candidate]));
    // The app-wide and @Use... copies of one class are separate nodes: show each name once.
    const unique = (providers: AppProvider[]) => [
      ...new Map(providers.map((candidate) => [`${candidate.moduleName}:${candidate.name}`, candidate])).values(),
    ];
    const dependents = (target: AppProvider) => unique(dependentsOf(map, target));
    const dependencies = (target: AppProvider) =>
      unique(
        target.dependencies
          .map((dep) => byId.get(dep.id))
          .filter((dep): dep is AppProvider => Boolean(dep)),
      );

    const lines = [
      `${provider.name} in ${provider.moduleName} (${where(provider)})`,
      "",
      `Depends on it (${depth} ${depth === 1 ? "level" : "levels"}):`,
      ...tree(provider, dependents, depth),
      "",
      `It depends on (${depth} ${depth === 1 ? "level" : "levels"}):`,
      ...tree(provider, dependencies, depth),
    ];
    if (matches.length > 1) {
      lines.push("", `Note: ${matches.length} providers share this name; this is the one in ${provider.moduleName}.`);
    }
    return [...lines, ...noteLines(context, ["provider:" + provider.name]), ...engineNote(map)].join("\n");
  },
});

/** Providers a module makes available to its importers, following re-exported modules. */
function exportedBy(map: AppMap, mod: AppModule, seen = new Set<string>()): Set<string> {
  const ids = new Set<string>();
  if (seen.has(mod.id)) return ids;
  seen.add(mod.id);
  for (const provider of map.providers) {
    if (provider.moduleId === mod.id && provider.exported) ids.add(provider.id);
  }
  const byId = moduleIndex(map);
  for (const reexported of mod.reexports) {
    const target = mod.imports.map((id) => byId.get(id)).find((imported) => imported?.name === reexported);
    if (target) for (const id of exportedBy(map, target, seen)) ids.add(id);
  }
  return ids;
}

/** Whether `from` already imports `to`, directly or through other modules. */
function reaches(map: AppMap, from: AppModule, to: AppModule): boolean {
  const seen = new Set<string>();
  const queue = [from];
  for (let current = queue.shift(); current; current = queue.shift()) {
    if (seen.has(current.id)) continue;
    seen.add(current.id);
    for (const imported of declaredImports(map, current)) {
      if (imported.id === to.id) return true;
      queue.push(imported);
    }
  }
  return false;
}

export const howToUse = defineTool({
  name: "how_to_use",
  title: "How to use a provider in a module",
  description:
    "Answers \"can module X inject provider Y, and if not, what exactly has to change?\". Checks " +
    "exports, imports, global modules and re-exports as Nest resolves them, and warns when the " +
    "needed import would create a circular dependency. Use it before adding a constructor " +
    "parameter, to avoid Nest's \"can't resolve dependencies\" error.",
  input: {
    provider: z.string().min(1).describe('Provider to inject, e.g. "UsersService".'),
    module: z.string().min(1).describe('Module that wants to inject it, e.g. "OrdersModule".'),
  },
  run(map, { provider: providerName, module: moduleName }) {
    const consumers = matchModules(map, moduleName);
    const consumer = consumers[0];
    if (!consumer) {
      const close = suggest(map.modules.map((mod) => mod.name), moduleName);
      return `No module named "${moduleName}".` + (close.length ? ` Did you mean: ${close.join(", ")}?` : "");
    }
    const candidates = findExact(map, providerName).filter((candidate) => candidate.kind === "provider");
    if (candidates.length === 0) return notFound(map, providerName);

    const byId = moduleIndex(map);
    const visibleModules = consumer.imports
      .map((id) => byId.get(id))
      .filter((mod): mod is AppModule => Boolean(mod));

    // Several registrations can share a name (one per forFeature call): prefer one already reachable.
    const reachable = (candidate: AppProvider) =>
      candidate.moduleId === consumer.id ||
      visibleModules.some((mod) => exportedBy(map, mod).has(candidate.id));
    const provider = candidates.find(reachable) ?? candidates[0];
    if (!provider) return notFound(map, providerName);
    const owner = byId.get(provider.moduleId);
    const head = `${provider.name} (${where(provider)}) is provided by ${provider.moduleName}.`;
    const note = engineNote(map);

    if (provider.moduleId === consumer.id) {
      return [head, `Yes: it belongs to ${consumer.name} itself. Add it to the constructor.`, ...note].join("\n");
    }
    const through = visibleModules.find((mod) => exportedBy(map, mod).has(provider.id));
    if (through) {
      const how = through.global
        ? `${through.name} is global, so nothing needs importing`
        : through.id === provider.moduleId
          ? `${consumer.name} imports ${through.name}, which exports it`
          : `${consumer.name} imports ${through.name}, which re-exports ${provider.moduleName}`;
      return [head, `Yes: ${how}. Add it to the constructor.`, ...note].join("\n");
    }
    if (provider.globalEnhancer) {
      return [head, `No, and it should not be: it is registered app-wide as ${provider.enhancer} and Nest applies it by itself.`, ...note].join("\n");
    }

    const steps: string[] = [];
    if (owner?.dynamic && owner.origin !== "app") {
      steps.push(
        `Add your own ${owner.name} registration that provides ${provider.name} to the imports of ${consumer.name} ` +
          `(the existing one belongs to another module and is not shared).`,
      );
    } else {
      if (!provider.exported) steps.push(`Add ${provider.name} to the exports of ${provider.moduleName}.`);
      const alreadyImported = consumer.imports.includes(provider.moduleId);
      if (!alreadyImported) steps.push(`Add ${provider.moduleName} to the imports of ${consumer.name}.`);
      if (owner && !alreadyImported && reaches(map, owner, consumer)) {
        steps.push(
          `Careful: ${provider.moduleName} already imports ${consumer.name} (directly or through other modules), so this ` +
            `creates a circular dependency. Prefer moving the shared logic to a third module, or emit an event; ` +
            `forwardRef() on both sides is the last resort.`,
        );
      }
    }
    return [head, `No: ${consumer.name} cannot inject it yet. To make it injectable:`, ...steps.map((step, i) => `${i + 1}. ${step}`), ...note].join("\n");
  },
});
