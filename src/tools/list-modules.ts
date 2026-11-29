import { z } from "zod";
import { controllersOf, declaredImports, defineTool, list, plural, providersOf, where } from "./shared";

const COMPACT_ABOVE = 20;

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
    text: z.string().optional().describe("Only modules whose name or file contains this."),
    limit: z.number().int().min(1).max(200).default(40),
    offset: z.number().int().min(0).default(0),
  },
  run(map, { scope, text, limit, offset }) {
    const fragment = text?.toLowerCase();
    const matching = map.modules.filter(
      (mod) =>
        (scope === "all" ? mod.origin !== "core" : mod.origin === "app") &&
        (!fragment || (mod.name + " " + (mod.file ?? "")).toLowerCase().includes(fragment)),
    );
    const modules = matching.slice(offset, offset + limit);
    if (modules.length === 0) return "No modules found.";

    const suffix = scope === "all" ? " (app and libraries)" : "";
    const lines = [
      matching.length === modules.length
        ? `${plural(matching.length, "module")}${suffix}:`
        : `${plural(matching.length, "module")}${suffix}, showing ${offset + 1}-${offset + modules.length}:`,
    ];
    for (const mod of modules) {
      const flags = [mod.global ? "global" : null, mod.dynamic ? "dynamic" : null].filter(Boolean);
      const imports = [...new Set(declaredImports(map, mod).map((imported) => imported.name))];
      const exported = providersOf(map, mod).filter((provider) => provider.exported).length;
      if (matching.length > COMPACT_ABOVE) {
        // Many modules: one line each, with counts. `describe` gives the names for any one.
        lines.push(
          `- ${mod.name} (${where(mod)})${flags.length ? ` [${flags.join(", ")}]` : ""}: ` +
            `imports ${imports.length}, ${plural(providersOf(map, mod).length, "provider")} (${exported} exported), ` +
            plural(controllersOf(map, mod).length, "controller"),
        );
        continue;
      }
      lines.push(
        `- ${mod.name} (${where(mod)})${flags.length ? ` [${flags.join(", ")}]` : ""}`,
        `    imports: ${list(imports)}`,
        `    holds: ${plural(providersOf(map, mod).length, "provider")} (${exported} exported), ` +
          plural(controllersOf(map, mod).length, "controller"),
      );
    }
    if (offset + modules.length < matching.length) {
      lines.push(`More modules available: call again with offset ${offset + modules.length}.`);
    }
    return lines.join("\n");
  },
});
