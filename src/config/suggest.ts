import * as fs from "node:fs";
import * as path from "node:path";
import { readSource } from "../map/build-map";
import { detectProject } from "../project/detect";
import { CONFIG_FILE } from "./config";

/**
 * A starting atlas.config.json, written from what the source shows: which modules are roots
 * (nothing imports them, so each is an app), and which folders hold several modules (each a
 * candidate layer). It is a draft for the team to edit, not a verdict on the architecture.
 */

export interface SuggestedConfig {
  file: string;
  /** The JSON text, with comments. */
  text: string;
  status: "created" | "exists" | "printed";
}

const appName = (moduleName: string) => {
  const base = moduleName.replace(/Module$/, "") || moduleName;
  const kebab = base.replace(/([a-z0-9])([A-Z])/g, "$1-$2").toLowerCase();
  return kebab === "app" ? "api" : kebab;
};

export function suggestConfig(options: { cwd: string; print: boolean }): SuggestedConfig {
  const project = detectProject({ cwd: options.cwd });
  const file = path.join(project.root, CONFIG_FILE);
  const facts = readSource(project);
  const modules = facts?.modules ?? [];

  const imported = new Set(modules.flatMap((mod) => mod.imports));
  const roots = modules.filter((mod) => !imported.has(mod.name));
  const apps = (roots.length > 0 ? roots : modules.slice(0, 1)).map((mod) => ({
    name: appName(mod.name),
    entry: `${mod.file}#${mod.name}`,
  }));

  // `src/modules/orders/orders.module.ts` -> `src/modules/*`. A folder with two or more
  // module folders inside is a candidate layer.
  const groups = new Map<string, number>();
  for (const mod of modules) {
    const parts = mod.file.split("/");
    if (parts.length < 3) continue;
    const pattern = `${parts.slice(0, -2).join("/")}/*`;
    groups.set(pattern, (groups.get(pattern) ?? 0) + 1);
  }
  const layers: Record<string, string> = {};
  for (const [pattern, count] of [...groups.entries()].sort()) {
    if (count < 2) continue;
    const name = pattern.split("/").at(-2) ?? "layer";
    layers[name in layers ? pattern.replace(/[^\w]+/g, "-") : name] = pattern;
  }
  const layerNames = Object.keys(layers);

  const lines = [
    "{",
    "  // Every way this project runs. Add a profile for each set of environment variables that",
    '  // changes which modules are loaded: { "name": "batch", "env": { "WORKER_KIND": "batch" } }',
    `  "apps": ${JSON.stringify(apps, null, 2).replace(/\n/g, "\n  ")},`,
    "",
    "  // The project's own decorators. A handler decorator marks a queue consumer, a listener or",
    '  // a job: { "decorator": "QueueConsumer", "kind": "queue" }',
    '  "vocabulary": { "handlers": [] },',
    "",
    "  // Folders that hold one kind of module. Rename the layers to what your team calls them.",
    `  "layers": ${JSON.stringify(layers, null, 2).replace(/\n/g, "\n  ")},`,
    "",
    '  "rules": {',
    '    "no-circular-modules": "error",',
    '    "no-circular-injection": "error",',
    '    "no-duplicate-provider": "error",',
    '    "handlers-registered": "error",',
    '    "routes-guarded": "warn"' + (layerNames.length > 1 ? "," : ""),
    ...(layerNames.length > 1
      ? [
          "    // Which layer may import from which. Start strict and loosen with the baseline:",
          "    //   npx nest-atlas check --update-baseline",
          `    "layer-imports": ["warn", { "allow": ${JSON.stringify(Object.fromEntries(layerNames.map((name) => [name, []])))} }]`,
        ]
      : []),
    "  }",
    "}",
    "",
  ];
  const text = lines.join("\n");

  if (options.print) return { file, text, status: "printed" };
  if (fs.existsSync(file)) return { file, text, status: "exists" };
  fs.writeFileSync(file, text);
  return { file, text, status: "created" };
}
