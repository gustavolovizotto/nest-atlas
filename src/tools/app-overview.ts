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
      map.entities.length ? `${plural(map.entities.length, "entity", "entities")} (list_entities)` : null,
      map.handlers.length ? `${plural(map.handlers.length, "event/job handler")} (list_handlers)` : null,
      map.configKeys.length ? `${plural(map.configKeys.length, "config key")} (config_keys)` : null,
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
