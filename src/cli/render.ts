import type { AppMap, AppModule } from "../model/app-map";
import type { ProbeFailure } from "../probe/probe-child";

export const STAGE_HINTS: Record<ProbeFailure["stage"], string> = {
  "load-nest": "Could not load NestJS from the project. Are its dependencies installed?",
  "load-entry":
    "The app failed while its files were being imported. Code that runs at import time (env validation, top-level connections) usually needs the same environment the app runs with: check your .env.",
  "create-app": "NestJS could not assemble the module graph. The message below is Nest's own.",
  "read-graph": "The app loaded, but its graph could not be read. Please report this.",
};

export function renderFailure(failure: ProbeFailure): string {
  const lines = [`nest-atlas could not map the app (${failure.stage}).`, "", failure.message];
  if (failure.stack.length > 0) lines.push("", ...failure.stack.map((line) => `  ${line}`));
  lines.push("", STAGE_HINTS[failure.stage]);
  return lines.join("\n");
}

function count(items: { origin: string }[]): string {
  const app = items.filter((item) => item.origin === "app").length;
  return `${app} in your code, ${items.length - app} from libraries and Nest`;
}

/** Human summary for the terminal. Tools never use this: they read the AppMap. */
export function renderSummary(map: AppMap, fromCache: boolean): string {
  const moduleById = new Map(map.modules.map((mod) => [mod.id, mod]));
  const appModules = map.modules.filter((mod) => mod.origin === "app");
  // Global modules are visible everywhere, so listing them per module is noise.
  const importNames = (mod: AppModule) => {
    const names = mod.imports
      .map((id) => moduleById.get(id))
      .filter((imported) => imported && imported.origin !== "core" && !imported.global)
      .map((imported) => imported?.name);
    return [...new Set(names)].join(", ");
  };

  const lines = [
    `${map.project.name}: NestJS ${map.project.nestVersion ?? "(version unknown)"}` +
      (map.project.platform ? ` on ${map.project.platform}` : ""),
    map.engine.probe
      ? `Mapped with ${map.engine.probe.loader}` +
        (fromCache ? " (from cache)" : ` in ${map.engine.probe.elapsedMs} ms`) +
        (map.engine.static ? `, plus ${map.engine.static.files} source files read` : "")
      : `Mapped from source only (${map.engine.static?.files ?? 0} files): the app could not be loaded`,
    "",
    `Modules:   ${count(map.modules)}`,
    `Providers: ${count(map.providers.filter((p) => p.kind !== "controller"))}`,
    `Routes:    ${map.routes.length} across ${new Set(map.routes.map((r) => r.controller)).size} controllers`,
  ];

  lines.push(
    `Also:      ${map.entities.length} entities, ${map.handlers.length} event/job handlers, ${map.configKeys.length} config keys`,
  );
  if (map.engine.probe?.initError) {
    lines.push("", `Warning: app.init() failed in preview mode: ${map.engine.probe.initError}`);
  }
  if (map.engine.probeFailure) {
    lines.push(
      "",
      `Warning: ${map.engine.probeFailure.message}`,
      "Wiring below is inferred from decorators; dynamic modules and library internals are missing.",
    );
  }

  lines.push("", "Your modules:");
  for (const mod of appModules) {
    lines.push(`  ${mod.name}  (${mod.file ?? "unknown file"})`);
    const imports = importNames(mod);
    if (imports) lines.push(`    imports: ${imports}`);
    const exported = map.providers.filter((p) => p.moduleId === mod.id && p.exported);
    if (exported.length > 0) lines.push(`    exports: ${exported.map((p) => p.name).join(", ")}`);
  }

  const globalModules = map.modules.filter((mod) => mod.global && mod.origin !== "core");
  if (globalModules.length > 0) {
    lines.push("", `Global modules (visible everywhere): ${globalModules.map((m) => m.name).join(", ")}`);
  }

  const globals = map.providers.filter((p) => p.globalEnhancer);
  if (globals.length > 0) {
    lines.push("", "App-wide enhancers:");
    for (const enhancer of globals) {
      lines.push(`  ${enhancer.enhancer ?? "enhancer"}: ${enhancer.name} (${enhancer.moduleName})`);
    }
  }
  return lines.join("\n");
}
