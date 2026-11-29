import { buildLayers } from "../rules/engine";
import {
  appWideEnhancers,
  controllersOf,
  declaredImports,
  defineTool,
  globalModules,
  isDeclaredProvider,
  bootstrapLines,
  engineNote,
  list,
  noteLines,
  plural,
  where,
} from "./shared";

const MAX_LISTED_MODULES = 24;

export const appOverview = defineTool({
  name: "app_overview",
  title: "App overview",
  description:
    "Start here. One-screen summary of this NestJS app as Nest actually assembled it: version, " +
    "platform, the app's own modules and how they import each other, global modules, and " +
    "app-wide guards/pipes/interceptors/filters. Use it before reading files to learn the app's shape.",
  input: {},
  run(map, _args, context) {
    const appModules = map.modules.filter((mod) => mod.origin === "app");
    const appProviders = map.providers.filter((p) => p.origin === "app" && isDeclaredProvider(p));
    const controllers = map.providers.filter((p) => p.kind === "controller");

    const lines = [
      `${map.project.name}: NestJS ${map.project.nestVersion ?? "(version unknown)"}` +
        (map.project.platform ? ` on ${map.project.platform}` : ""),
      `${plural(appModules.length, "app module")}, ${plural(appProviders.length, "app provider")}, ` +
        `${plural(controllers.length, "controller")}, ${plural(map.routes.length, "route")}.`,
      "",
      "App modules:",
    ];
    if (appModules.length > MAX_LISTED_MODULES) {
      // A large app is described by its groups and its hubs: listing every module would spend
      // the context this tool exists to save. `list` and `describe` give the rest on demand.
      lines.pop();
      const layers = context.config ? buildLayers(context.config) : null;
      const groupOf = (mod: (typeof appModules)[number]) =>
        (layers?.names.length ? layers.ofModule(mod) : null) ??
        (mod.file ? mod.file.split("/").slice(0, -2).join("/") || "(root)" : "(unknown)");
      const groups = new Map<string, number>();
      for (const mod of appModules) groups.set(groupOf(mod), (groups.get(groupOf(mod)) ?? 0) + 1);
      lines.push(layers?.names.length ? "Modules by layer:" : "Modules by folder:");
      for (const [group, count] of [...groups.entries()].sort((a, b) => b[1] - a[1]).slice(0, 12)) {
        lines.push(`- ${group}: ${plural(count, "module")}`);
      }
      const importers = new Map<string, number>();
      for (const mod of appModules) {
        for (const imported of new Set(declaredImports(map, mod).map((m) => m.name))) {
          importers.set(imported, (importers.get(imported) ?? 0) + 1);
        }
      }
      const hubs = [...importers.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).slice(0, 8);
      if (hubs.length > 0) {
        lines.push("", "Most imported modules (a change there reaches the most code):");
        for (const [name, count] of hubs) lines.push(`- ${name}: imported by ${plural(count, "module")}`);
      }
      lines.push("", 'Use list { what: "modules" } to page through all of them, and describe for any one.');
    } else {
      for (const mod of appModules) {
        const routes = controllersOf(map, mod).reduce(
          (total, controller) => total + map.routes.filter((r) => r.controllerId === controller.id).length,
          0,
        );
        const imports = declaredImports(map, mod).map((imported) => imported.name);
        const details = [`imports ${list([...new Set(imports)], "nothing")}`];
        if (routes > 0) details.push(plural(routes, "route"));
        lines.push(`- ${mod.name} (${where(mod)}): ${details.join("; ")}`);
      }
    }
    if (context.targets && context.targets.length > 1) {
      lines.push(
        "",
        `This project runs as ${context.targets.length} apps or profiles: ${context.targets.join(", ")}. ` +
          `This answer is about ${map.project.app}${map.project.profile === "default" ? "" : ` / ${map.project.profile}`}; pass \`app\` to ask about another.`,
      );
    }

    const globals = globalModules(map);
    if (globals.length > 0) {
      lines.push(
        "",
        "Global modules (their exports are injectable anywhere, no import needed):",
        `  ${list([...new Set(globals.map((mod) => `${mod.name} (${where(mod)})`))])}`,
      );
    }

    const enhancers = appWideEnhancers(map);
    if (enhancers.length > 0) {
      lines.push("", "App-wide enhancers (apply to every route):");
      for (const enhancer of enhancers) {
        lines.push(`- ${enhancer.enhancer ?? "enhancer"} ${enhancer.name} (${where(enhancer)}), registered in ${enhancer.moduleName}`);
      }
    }

    const more = [
      map.entities.length ? `${plural(map.entities.length, "entity", "entities")} (list entities)` : null,
      map.handlers.length ? `${plural(map.handlers.length, "event/job handler")} (list handlers)` : null,
      map.configKeys.length ? `${plural(map.configKeys.length, "config key")} (list config)` : null,
    ].filter(Boolean);
    if (more.length > 0) lines.push("", `Also mapped: ${more.join(", ")}.`);

    lines.push("", ...bootstrapLines(map));
    const note = engineNote(map);
    if (note.length > 0) lines.push("", ...note);
    lines.push(...noteLines(context, ["app"]));
    if (context.notes.length > 0) {
      lines.push("", "The team keeps " + plural(context.notes.length, "note") + " about this app (list_notes); they also come with the answers about what they describe.");
    }
    return lines.join("\n");
  },
});
