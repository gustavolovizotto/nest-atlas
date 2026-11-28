import type { AppMap, AppModule, AppProvider } from "../model/app-map";
import { declaredImports, isDeclaredProvider } from "../tools/shared";

/**
 * Project guidelines for AI agents, written from the map rather than from a template.
 * Every line is a fact about this app, with a count where it is a convention, so a reader can
 * tell a rule everyone follows from one that holds most of the time.
 *
 * The output must be deterministic: `guidelines --check` compares it byte for byte.
 */

export interface GuidelineInput {
  map: AppMap;
  /** `scripts` of the project's package.json. */
  scripts: Record<string, string>;
  /** `yarn`, `pnpm`, `npm`... as detected from the lockfile. */
  packageManager: string;
  /** Path aliases of tsconfig.json, e.g. `@shared/*`. */
  aliases: string[];
  /** Test files found, relative to the project root. Only their location is used. */
  testFiles: string[];
}

const MIN_SAMPLES = 3;
const MIN_SHARE = 0.7;
/** Nest's own handler decorators: they configure the response, they are not a project convention. */
const FRAMEWORK_DECORATORS = new Set(["HttpCode", "Header", "Redirect", "Render", "Version", "Sse", "Bind"]);
const SCRIPT_ORDER = ["dev", "start:dev", "start", "build", "typecheck", "lint", "format", "format:check", "test", "test:e2e", "test:cov"];

const dirOf = (file: string) => (file.includes("/") ? file.slice(0, file.lastIndexOf("/")) : "");
const baseOf = (file: string) => file.slice(file.lastIndexOf("/") + 1);
const byName = <T extends { name: string }>(a: T, b: T) => a.name.localeCompare(b.name);
const unique = <T>(values: T[]) => [...new Set(values)];

/** The most common value, with how many of the samples share it. */
function dominant(values: string[]): { value: string; count: number; total: number } | null {
  if (values.length < MIN_SAMPLES) return null;
  const counts = new Map<string, number>();
  for (const value of values) counts.set(value, (counts.get(value) ?? 0) + 1);
  const [value, count] = [...counts.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))[0] ?? ["", 0];
  return count / values.length >= MIN_SHARE ? { value, count, total: values.length } : null;
}

const share = (count: number, total: number) => (count === total ? `all ${total}` : `${count} of ${total}`);

function moduleSection(map: AppMap, appModules: AppModule[]): string[] {
  const lines = ["### Modules", ""];
  for (const mod of appModules) {
    const imports = unique(declaredImports(map, mod).map((imported) => imported.name));
    const exported = map.providers
      .filter((provider) => provider.moduleId === mod.id && provider.exported && isDeclaredProvider(provider))
      .map((provider) => provider.name)
      .sort();
    const routes = map.routes.filter((route) => route.moduleName === mod.name).length;
    lines.push(
      `- \`${mod.name}\` (\`${mod.file ?? "?"}\`)${mod.global ? ", global" : ""}` +
        `: imports ${imports.length ? imports.map((name) => `\`${name}\``).join(", ") : "nothing"}` +
        `; exports ${exported.length ? exported.map((name) => `\`${name}\``).join(", ") : "nothing"}` +
        (routes ? `; ${routes} ${routes === 1 ? "route" : "routes"}` : ""),
    );
  }

  const appNames = new Set(appModules.map((mod) => mod.name));
  const edges = appModules.flatMap((mod) =>
    declaredImports(map, mod)
      .filter((imported) => appNames.has(imported.name))
      .map((imported) => [mod.name, imported.name] as const),
  );
  const nonRoot = edges.filter(([from]) => !isRoot(map, from, appModules));
  if (nonRoot.length > 0) {
    lines.push(
      "",
      `Dependencies between feature modules, as they are today: ${unique(nonRoot.map(([from, to]) => `\`${from}\` -> \`${to}\``)).join(", ")}. ` +
        "A new import in the opposite direction creates a circular dependency.",
    );
  }
  lines.push(
    "",
    "A provider is injectable outside its module only if the module lists it in `exports`. " +
      "Before injecting across modules, check with the `how_to_use` tool.",
  );
  return lines;
}

/** The root module is the one no other app module imports. */
function isRoot(map: AppMap, name: string, appModules: AppModule[]): boolean {
  return !appModules.some((mod) => declaredImports(map, mod).some((imported) => imported.name === name));
}

function globalsSection(map: AppMap): string[] {
  // Libraries register internal global modules too; list the ones the app itself declares.
  const declared = new Set(map.modules.flatMap((mod) => mod.declaredImports ?? []));
  const globals = map.modules.filter(
    (mod) => mod.global && mod.origin !== "core" && (mod.origin === "app" || declared.has(mod.name)),
  );
  const enhancers = map.providers.filter((provider) => provider.globalEnhancer);
  const bootstrap = map.bootstrap;
  const lines: string[] = [];
  if (globals.length > 0) {
    lines.push(
      `- Global modules, injectable everywhere without importing: ${unique(globals.map((mod) => `\`${mod.name}\``)).sort().join(", ")}.`,
    );
  }
  for (const enhancer of [...enhancers].sort(byName)) {
    lines.push(
      `- \`${enhancer.name}\` (${enhancer.enhancer ?? "enhancer"}) runs on every route; it is registered in \`${enhancer.moduleName}\`` +
        (enhancer.file ? ` (\`${enhancer.file}\`)` : "") +
        ". Do not add it to controllers.",
    );
  }
  if (bootstrap) {
    if (bootstrap.globalPrefix) lines.push(`- Every route path is prefixed with \`/${bootstrap.globalPrefix.replace(/^\//, "")}\` (set in \`${bootstrap.file}\`).`);
    if (bootstrap.versioning) lines.push(`- API versioning is enabled in \`${bootstrap.file}\`: \`${bootstrap.versioning}\`.`);
    const applied: [string, string[]][] = [
      ["pipes", bootstrap.globalPipes],
      ["guards", bootstrap.globalGuards],
      ["interceptors", bootstrap.globalInterceptors],
      ["filters", bootstrap.globalFilters],
    ];
    for (const [kind, values] of applied) {
      if (values.length > 0) lines.push(`- Global ${kind} set in \`${bootstrap.file}\`: ${values.map((value) => `\`${value}\``).join(", ")}.`);
    }
  }
  return lines.length > 0 ? ["### Applies to the whole app", "", ...lines] : [];
}

function routeSection(map: AppMap): string[] {
  const total = map.routes.length;
  if (total === 0) return [];
  const lines: string[] = [];
  const withSource = map.routes.filter((route) => route.source);

  // The project's own decorators on handlers: usually its authorization vocabulary.
  const counts = new Map<string, number>();
  for (const route of withSource) {
    // On the handler or on its controller: both decide what applies to the route.
    const names = unique(
      (route.source?.decorators ?? [])
        .map((decorator) => decorator.name)
        .filter((name) => !name.startsWith("Api") && !name.startsWith("Use") && !FRAMEWORK_DECORATORS.has(name)),
    );
    for (const name of names) counts.set(name, (counts.get(name) ?? 0) + 1);
  }
  const custom = [...counts.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).slice(0, 6);
  if (custom.length > 0) {
    const covered = withSource.filter((route) =>
      (route.source?.decorators ?? []).some((d) => counts.has(d.name)),
    ).length;
    lines.push(
      `- Decorators the project puts on routes (handler or controller): ${custom.map(([name, count]) => `\`@${name}\` (${count} of ${total} routes)`).join(", ")}.` +
        (covered === total ? " Every route carries at least one of them: a new route needs one too." : ""),
    );
  }

  const swagger = withSource.filter((route) => (route.source?.decorators ?? []).some((d) => d.name.startsWith("Api"))).length;
  if (swagger / total >= MIN_SHARE) lines.push(`- Routes are documented with Swagger decorators (${share(swagger, total)}).`);

  const entityNames = new Set(map.entities.map((entity) => entity.name));
  const typed = withSource.filter((route) => route.source?.returnType);
  if (typed.length / total >= MIN_SHARE) {
    const returningEntity = typed.filter((route) =>
      (route.source?.returnType?.match(/\b[A-Z]\w*\b/g) ?? []).some((name) => entityNames.has(name)),
    ).length;
    lines.push(
      `- Handlers declare their return type (${share(typed.length, total)})` +
        (entityNames.size > 0
          ? returningEntity === 0
            ? "; none returns an entity directly: responses go through DTOs."
            : `; ${returningEntity} return an entity directly.`
          : "."),
    );
  }

  const bodyTypes = unique(
    withSource.flatMap((route) =>
      (route.source?.params ?? []).filter((param) => param.source === "body").map((param) => param.type),
    ),
  );
  const bodyShapes = map.shapes.filter((shape) => bodyTypes.includes(shape.name));
  if (bodyShapes.length >= MIN_SAMPLES) {
    const validated = bodyShapes.filter((shape) =>
      shape.properties.some((property) => property.decorators.some((d) => /^(Is|Min|Max|Matches|Validate|Array|Length|Equals|Contains)/.test(d.name))),
    ).length;
    lines.push(`- Request bodies are DTO classes validated with class-validator decorators (${share(validated, bodyShapes.length)} body DTOs).`);
  }
  return lines.length > 0 ? ["### Routes", "", ...lines] : [];
}

function testPlacement(file: string): string {
  if (file.includes("/__tests__/")) return "a `__tests__/` folder next to the code";
  const top = file.split("/")[0] ?? "";
  if (["test", "tests", "e2e"].includes(top)) return `the top-level \`${top}/\` folder`;
  return "the same folder as the file they test";
}

function layoutSection(input: GuidelineInput, appModules: AppModule[]): string[] {
  const { map } = input;
  const moduleDirs = appModules
    .filter((mod) => mod.file)
    .map((mod) => ({ mod, dir: dirOf(mod.file ?? "") }))
    .filter(({ dir }) => dir !== "")
    .sort((a, b) => b.dir.length - a.dir.length);
  /** Folder of a file inside the module that owns it: `controllers`, or `.` for the module root. */
  const folderIn = (file: string): string | null => {
    const owner = moduleDirs.find(({ dir }) => file.startsWith(`${dir}/`));
    if (!owner) return null;
    const rest = file.slice(owner.dir.length + 1);
    return rest.includes("/") ? rest.slice(0, rest.indexOf("/")) : ".";
  };
  const own = (provider: AppProvider) => provider.origin === "app" && provider.file !== null;
  const groups: { label: string; files: string[]; suffix: string }[] = [
    { label: "controllers", files: map.providers.filter((p) => own(p) && p.kind === "controller").map((p) => p.file ?? ""), suffix: ".controller.ts" },
    {
      label: "services",
      files: map.providers.filter((p) => own(p) && isDeclaredProvider(p) && p.name.endsWith("Service")).map((p) => p.file ?? ""),
      suffix: ".service.ts",
    },
    { label: "DTOs", files: map.shapes.filter((shape) => /Dto$/.test(shape.name)).map((shape) => shape.file), suffix: ".dto.ts" },
    { label: "entities", files: map.entities.map((entity) => entity.file), suffix: ".entity.ts" },
  ];

  const lines: string[] = [];
  const placement: string[] = [];
  const naming: string[] = [];
  for (const group of groups) {
    const files = unique(group.files);
    const folder = dominant(files.map(folderIn).filter((value): value is string => value !== null));
    if (folder) {
      placement.push(`${group.label} in ${folder.value === "." ? "the module's own folder" : `\`${folder.value}/\``} (${share(folder.count, folder.total)})`);
    }
    if (files.length >= MIN_SAMPLES) {
      const named = files.filter((file) => baseOf(file).endsWith(group.suffix)).length;
      if (named / files.length >= MIN_SHARE) naming.push(`\`*${group.suffix}\` for ${group.label} (${share(named, files.length)})`);
    }
  }
  if (placement.length > 0) lines.push(`- Inside a module folder: ${placement.join("; ")}.`);
  if (naming.length > 0) lines.push(`- File names: ${naming.join("; ")}.`);

  const roots = dominant(moduleDirs.filter(({ mod }) => !isRoot(map, mod.name, appModules)).map(({ dir }) => dirOf(dir)));
  if (roots && roots.value) lines.push(`- Feature modules live under \`${roots.value}/\`, one folder each (${share(roots.count, roots.total)}).`);

  const tests = dominant(input.testFiles.map(testPlacement));
  if (tests) lines.push(`- Tests live in ${tests.value} (${share(tests.count, tests.total)} test files).`);
  if (input.aliases.length > 0) {
    const aliases = [...input.aliases].sort().map((alias) => `\`${alias}\``);
    lines.push(`- Import aliases from tsconfig: ${aliases.join(", ")}.`);
  }
  return lines.length > 0 ? ["### Where things go", "", ...lines] : [];
}

function dataSection(map: AppMap): string[] {
  const lines: string[] = [];
  if (map.entities.length > 0) {
    const entities = [...map.entities].sort(byName);
    lines.push(
      `- TypeORM entities (${entities.length}): ${entities.map((entity) => `\`${entity.name}\`${entity.table ? ` -> \`${entity.table}\`` : ""}`).join(", ")}.`,
    );
    const base = dominant(entities.map((entity) => entity.extends ?? "(none)"));
    if (base && base.value !== "(none)") lines.push(`- Entities extend \`${base.value}\` (${share(base.count, base.total)}).`);
  }
  if (map.handlers.length > 0) {
    const kinds = new Map<string, number>();
    for (const handler of map.handlers) kinds.set(handler.kind, (kinds.get(handler.kind) ?? 0) + 1);
    lines.push(
      `- Work outside HTTP requests: ${[...kinds.entries()].sort().map(([kind, count]) => `${count} ${kind} ${count === 1 ? "handler" : "handlers"}`).join(", ")} (see the \`list_handlers\` tool).`,
    );
  }
  if (map.configKeys.length > 0) {
    lines.push(
      `- The code reads ${map.configKeys.length} environment variables: ${map.configKeys.map((entry) => `\`${entry.key}\``).join(", ")}.`,
    );
  }
  return lines.length > 0 ? ["### Data, background work and configuration", "", ...lines] : [];
}

function commandSection(input: GuidelineInput): string[] {
  const names = Object.keys(input.scripts);
  if (names.length === 0) return [];
  // The everyday ones in full; the rest by name, so the block stays short.
  const everyday = SCRIPT_ORDER.filter((name) => names.includes(name));
  const others = names.filter((name) => !SCRIPT_ORDER.includes(name)).sort();
  const run = input.packageManager === "npm" ? "npm run" : input.packageManager;
  const lines = everyday.map((name) => `- \`${run} ${name}\`: \`${input.scripts[name]}\``);
  if (others.length > 0) lines.push(`- Other scripts: ${others.map((name) => `\`${name}\``).join(", ")}.`);
  return ["### Commands", "", ...lines];
}

export function generateGuidelines(input: GuidelineInput): string {
  const { map } = input;
  const appModules = map.modules.filter((mod) => mod.origin === "app").sort(byName);
  const controllers = map.providers.filter((provider) => provider.kind === "controller").length;
  const stack = [
    `NestJS ${map.project.nestVersion ?? "(version unknown)"}`,
    map.project.platform,
    map.entities.length > 0 ? "TypeORM" : null,
  ].filter(Boolean);

  const sections = [
    [
      "## How this NestJS app is wired",
      "",
      `Generated by nest-atlas from the app itself: ${stack.join(", ")}; ${appModules.length} modules, ${controllers} controllers, ${map.routes.length} routes. ` +
        "Do not edit this block by hand: run `npx nest-atlas guidelines` to refresh it.",
      ...(map.engine.probe
        ? []
        : ["", "The app could not be loaded when this was generated, so the wiring below was read from decorators only."]),
    ],
    moduleSection(map, appModules),
    globalsSection(map),
    routeSection(map),
    layoutSection(input, appModules),
    dataSection(map),
    commandSection(input),
    [
      "### Before changing code, ask the app",
      "",
      "The `nest-atlas` MCP tools answer from the running module graph. Use `find_provider` before creating a service, " +
        "`how_to_use` before adding a constructor dependency, `describe_module` or `describe_route` before changing one, " +
        "and `diagnose` after structural changes. When you learn something about a module, route or provider that " +
        "the code does not show, record it with `add_note`: it comes back in later answers about it.",
    ],
  ];
  return sections
    .filter((section) => section.length > 0)
    .map((section) => section.join("\n"))
    .join("\n\n");
}
