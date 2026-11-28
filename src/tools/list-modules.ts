import { z } from "zod";
import { controllersOf, declaredImports, defineTool, list, plural, providersOf, where } from "./shared";

export const listModules = defineTool({
  name: "list_modules",
  title: "List modules",
  description:
    "Lists the modules of this NestJS app with where each lives, what it imports and how much it holds. " +
    "By default only the app's own modules; pass scope \"all\" to include library modules " +
    "(TypeOrmModule, ConfigModule, ...) that the app wires in.",
  input: {
    scope: z
      .enum(["app", "all"])
      .default("app")
      .describe('"app": only modules written in this project. "all": also modules from installed libraries.'),
  },
  run(map, { scope }) {
    const modules = map.modules.filter((mod) =>
      scope === "all" ? mod.origin !== "core" : mod.origin === "app",
    );
    if (modules.length === 0) return "No modules found.";

    const lines = [`${plural(modules.length, "module")}${scope === "all" ? " (app and libraries)" : ""}:`];
    for (const mod of modules) {
      const flags = [mod.global ? "global" : null, mod.dynamic ? "dynamic" : null].filter(Boolean);
      const imports = [...new Set(declaredImports(map, mod).map((imported) => imported.name))];
      const exported = providersOf(map, mod).filter((provider) => provider.exported).length;
      lines.push(
        `- ${mod.name} (${where(mod)})${flags.length ? ` [${flags.join(", ")}]` : ""}`,
        `    imports: ${list(imports)}`,
        `    holds: ${plural(providersOf(map, mod).length, "provider")} (${exported} exported), ` +
          plural(controllersOf(map, mod).length, "controller"),
      );
    }
    return lines.join("\n");
  },
});
