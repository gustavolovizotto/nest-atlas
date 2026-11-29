import * as fs from "node:fs";
import * as path from "node:path";
import {
  Node,
  Project,
  SyntaxKind,
  type ClassDeclaration,
  type Decorator as TsDecorator,
  type Expression,
  type SourceFile,
} from "ts-morph";
import type { Bootstrap, ConfigKey, Decorator } from "../model/app-map";

/**
 * Static engine, step 1: read the source and write down plain facts about it.
 * Syntax only, no type checker: it stays fast and works on code that does not compile or
 * cannot be loaded. Interpreting the facts (routes, entities, graph) happens in derive.ts.
 */

export interface StaticParam {
  name: string;
  type: string;
  decorators: Decorator[];
}

export interface StaticMethod {
  name: string;
  line: number;
  decorators: Decorator[];
  params: StaticParam[];
  returnType: string | null;
}

export interface StaticProperty {
  name: string;
  type: string;
  optional: boolean;
  decorators: Decorator[];
}

export interface StaticClass {
  name: string;
  file: string;
  line: number;
  decorators: Decorator[];
  extends: string | null;
  implements: string[];
  ctorParams: StaticParam[];
  properties: StaticProperty[];
  methods: StaticMethod[];
}

/** One entry of a module's `providers` array. */
export interface StaticProviderDecl {
  /** Class name, or the token when the entry is `{ provide: TOKEN, ... }`. */
  name: string;
  token: string | null;
  useClass: string | null;
}

export interface StaticModule {
  name: string;
  file: string;
  line: number;
  global: boolean;
  imports: string[];
  providers: StaticProviderDecl[];
  controllers: string[];
  exports: string[];
}

export interface StaticFacts {
  elapsedMs: number;
  files: number;
  classes: StaticClass[];
  modules: StaticModule[];
  /** file -> imported identifier -> npm package, for identifiers that come from a package. */
  packages: Map<string, Map<string, string>>;
  configKeys: ConfigKey[];
  bootstrap: Bootstrap | null;
}

const MAX_ARGS_CHARS = 160;
const squeeze = (text: string) => text.replace(/\s+/g, " ").trim();
const clip = (text: string) =>
  text.length > MAX_ARGS_CHARS ? `${text.slice(0, MAX_ARGS_CHARS - 1)}…` : text;

/** `"users"` -> users. Anything that is not a plain string literal comes back untouched. */
export function unquote(text: string): string {
  const match = /^(["'`])([^"'`$]*)\1$/.exec(text.trim());
  return match?.[2] ?? text.trim();
}

function readDecorator(decorator: TsDecorator): Decorator {
  const args = decorator.getArguments().map((arg) => squeeze(arg.getText()));
  return { name: decorator.getName(), args: clip(args.join(", ")) };
}

const typeText = (node: { getTypeNode(): Node | undefined }) =>
  squeeze(node.getTypeNode()?.getText() ?? "unknown");

/**
 * The class a module-array element refers to:
 * `UsersModule`, `ConfigModule.forRoot(...)`, `forwardRef(() => CatsModule)`,
 * or a local constant holding any of those.
 */
function referencedName(expression: Expression | undefined, file: SourceFile, depth = 0): string | null {
  if (!expression || depth > 4) return null;
  if (Node.isIdentifier(expression)) {
    const declaration = findVariable(file, expression.getText());
    const initializer = declaration?.getInitializer();
    return initializer ? referencedName(initializer, file, depth + 1) : expression.getText();
  }
  if (Node.isCallExpression(expression)) {
    const callee = expression.getExpression();
    if (Node.isIdentifier(callee) && callee.getText() === "forwardRef") {
      const arrow = expression.getArguments()[0];
      if (arrow && Node.isArrowFunction(arrow)) {
        const body = arrow.getBody();
        return Node.isExpression(body) ? referencedName(body, file, depth + 1) : null;
      }
      return null;
    }
    return referencedName(callee, file, depth + 1);
  }
  if (Node.isPropertyAccessExpression(expression)) {
    return referencedName(expression.getExpression(), file, depth + 1);
  }
  if (Node.isAwaitExpression(expression) || Node.isParenthesizedExpression(expression)) {
    return referencedName(expression.getExpression(), file, depth + 1);
  }
  return null;
}

/** Elements of an array written inline or held in a local constant. */
/** A variable declared anywhere in the file: at the top, or inside the function that builds a list. */
function findVariable(file: SourceFile, name: string) {
  return (
    file.getVariableDeclaration(name) ??
    file.getDescendantsOfKind(SyntaxKind.VariableDeclaration).find((declaration) => declaration.getName() === name)
  );
}

/** What a locally declared function can return: the expression of each `return`, or an arrow's body. */
function returnedExpressions(file: SourceFile, name: string): Expression[] {
  const declared = file.getFunction(name);
  if (declared) {
    return declared
      .getDescendantsOfKind(SyntaxKind.ReturnStatement)
      .map((statement) => statement.getExpression())
      .filter((expression): expression is Expression => expression !== undefined);
  }
  const initializer = findVariable(file, name)?.getInitializer();
  if (initializer && (Node.isArrowFunction(initializer) || Node.isFunctionExpression(initializer))) {
    const body = initializer.getBody();
    if (Node.isExpression(body)) return [body];
    return body
      .getDescendantsOfKind(SyntaxKind.ReturnStatement)
      .map((statement) => statement.getExpression())
      .filter((expression): expression is Expression => expression !== undefined);
  }
  return [];
}

/**
 * Elements of a list written inline, held in a constant, or built by a local function.
 *
 * Lists that depend on a condition (`flag ? a : []`, an early `return`) yield every element
 * that can appear in any branch: the result is what the list may contain, not what it contains
 * under one particular environment. Only the runtime engine knows the latter.
 */
function arrayElements(expression: Expression | undefined, file: SourceFile, depth = 0): Expression[] {
  if (!expression || depth > 6) return [];
  const again = (next: Expression | undefined) => arrayElements(next, file, depth + 1);
  if (Node.isArrayLiteralExpression(expression)) {
    return expression.getElements().flatMap((element) =>
      Node.isSpreadElement(element) ? again(element.getExpression()) : [element],
    );
  }
  if (Node.isIdentifier(expression)) return again(findVariable(file, expression.getText())?.getInitializer());
  if (Node.isConditionalExpression(expression)) {
    return [...again(expression.getWhenTrue()), ...again(expression.getWhenFalse())];
  }
  if (Node.isParenthesizedExpression(expression) || Node.isAsExpression(expression)) {
    return again(expression.getExpression());
  }
  if (Node.isCallExpression(expression)) {
    const callee = expression.getExpression();
    // `[...a].concat(b)`, `a.filter(Boolean)`: the list being transformed still holds the elements.
    if (Node.isPropertyAccessExpression(callee)) {
      return [
        ...again(callee.getExpression()),
        ...(callee.getName() === "concat" ? expression.getArguments().flatMap((arg) => again(arg as Expression)) : []),
      ];
    }
    if (Node.isIdentifier(callee)) {
      const seen = new Set<string>();
      return returnedExpressions(file, callee.getText())
        .flatMap(again)
        .filter((element) => {
          const text = element.getText();
          return seen.has(text) ? false : (seen.add(text), true);
        });
    }
  }
  return [];
}

function readProviderDecl(element: Expression, file: SourceFile): StaticProviderDecl | null {
  if (Node.isObjectLiteralExpression(element)) {
    const initializerOf = (name: string) => {
      const property = element.getProperty(name);
      return property && Node.isPropertyAssignment(property) ? property.getInitializer() : undefined;
    };
    const provide = initializerOf("provide");
    if (!provide) return null;
    const token = unquote(squeeze(provide.getText()));
    return { name: token, token, useClass: referencedName(initializerOf("useClass"), file) };
  }
  // A bare string is a token: `exports: ["MAX_ITEMS"]`.
  if (Node.isStringLiteral(element) || Node.isNoSubstitutionTemplateLiteral(element)) {
    const token = element.getLiteralText();
    return { name: token, token, useClass: null };
  }
  const name = referencedName(element, file);
  return name ? { name, token: null, useClass: null } : null;
}

function readModule(cls: ClassDeclaration, name: string, file: string, line: number): StaticModule | null {
  const decorator = cls.getDecorator("Module");
  if (!decorator) return null;
  const source = cls.getSourceFile();
  const config = decorator.getArguments()[0];
  const listOf = (property: string): Expression[] => {
    if (!config || !Node.isObjectLiteralExpression(config)) return [];
    const assignment = config.getProperty(property);
    return assignment && Node.isPropertyAssignment(assignment)
      ? arrayElements(assignment.getInitializer(), source)
      : [];
  };
  const names = (property: string) =>
    listOf(property)
      .map((element) => referencedName(element, source))
      .filter((value): value is string => value !== null);

  return {
    name,
    file,
    line,
    global: cls.getDecorator("Global") !== undefined,
    imports: names("imports"),
    providers: listOf("providers")
      .map((element) => readProviderDecl(element, source))
      .filter((value): value is StaticProviderDecl => value !== null),
    controllers: names("controllers"),
    // An export is a class, a token, or a whole `{ provide }` object.
    exports: listOf("exports")
      .map((element) => readProviderDecl(element, source)?.name ?? null)
      .filter((value): value is string => value !== null),
  };
}

function readClass(cls: ClassDeclaration, name: string, file: string, line: number): StaticClass {
  const ctor = cls.getConstructors()[0];
  return {
    name,
    file,
    line,
    decorators: cls.getDecorators().map(readDecorator),
    extends: cls.getExtends() ? squeeze(cls.getExtends()?.getText() ?? "") : null,
    implements: cls.getImplements().map((clause) => squeeze(clause.getText())),
    ctorParams: (ctor?.getParameters() ?? []).map((param) => ({
      name: param.getName(),
      type: typeText(param),
      decorators: param.getDecorators().map(readDecorator),
    })),
    properties: cls.getProperties().map((property) => ({
      name: property.getName(),
      type: typeText(property),
      optional: property.hasQuestionToken(),
      decorators: property.getDecorators().map(readDecorator),
    })),
    methods: cls.getMethods().map((method) => ({
      name: method.getName(),
      line: method.getNameNode().getStartLineNumber(),
      decorators: method.getDecorators().map(readDecorator),
      params: method.getParameters().map((param) => ({
        name: param.getName(),
        type: typeText(param),
        decorators: param.getDecorators().map(readDecorator),
      })),
      returnType: method.getReturnTypeNode() ? squeeze(method.getReturnTypeNode()?.getText() ?? "") : null,
    })),
  };
}

/** npm package behind a module specifier, or null when it points into the project. */
function packageOf(specifier: string, aliases: string[]): string | null {
  if (specifier.startsWith(".") || path.isAbsolute(specifier)) return null;
  if (aliases.some((alias) => specifier === alias || specifier.startsWith(alias))) return null;
  const [first, second] = specifier.split("/");
  if (!first) return null;
  return first.startsWith("@") && second ? `${first}/${second}` : first;
}

function readConfigKeys(source: SourceFile, file: string, found: Map<string, ConfigKey>): void {
  const note = (key: string, node: Node, via: "process.env" | "ConfigService") => {
    const entry = found.get(key) ?? { key, uses: [] };
    const line = node.getStartLineNumber();
    if (!entry.uses.some((use) => use.file === file && use.line === line)) entry.uses.push({ file, line, via });
    found.set(key, entry);
  };
  for (const access of source.getDescendantsOfKind(SyntaxKind.PropertyAccessExpression)) {
    if (access.getExpression().getText() === "process.env") note(access.getName(), access, "process.env");
  }
  for (const access of source.getDescendantsOfKind(SyntaxKind.ElementAccessExpression)) {
    const argument = access.getArgumentExpression();
    if (access.getExpression().getText() === "process.env" && argument && Node.isStringLiteral(argument)) {
      note(argument.getLiteralText(), access, "process.env");
    }
  }
  for (const call of source.getDescendantsOfKind(SyntaxKind.CallExpression)) {
    const callee = call.getExpression();
    if (!Node.isPropertyAccessExpression(callee)) continue;
    if (!["get", "getOrThrow"].includes(callee.getName())) continue;
    if (!/config/i.test(callee.getExpression().getText())) continue;
    const first = call.getArguments()[0];
    if (first && Node.isStringLiteral(first)) note(first.getLiteralText(), call, "ConfigService");
  }
}

function readBootstrap(source: SourceFile, file: string): Bootstrap {
  const bootstrap: Bootstrap = {
    file,
    globalPrefix: null,
    versioning: null,
    globalPipes: [],
    globalGuards: [],
    globalInterceptors: [],
    globalFilters: [],
    cors: false,
  };
  const lists: Record<string, string[]> = {
    useGlobalPipes: bootstrap.globalPipes,
    useGlobalGuards: bootstrap.globalGuards,
    useGlobalInterceptors: bootstrap.globalInterceptors,
    useGlobalFilters: bootstrap.globalFilters,
  };
  for (const call of source.getDescendantsOfKind(SyntaxKind.CallExpression)) {
    const callee = call.getExpression();
    if (!Node.isPropertyAccessExpression(callee)) continue;
    const args = call.getArguments().map((arg) => clip(squeeze(arg.getText())));
    const method = callee.getName();
    if (method === "setGlobalPrefix" && args[0]) bootstrap.globalPrefix = unquote(args[0]);
    else if (method === "enableVersioning") bootstrap.versioning = args[0] ?? "enabled";
    else if (method === "enableCors") bootstrap.cors = true;
    else lists[method]?.push(...args);
  }
  return bootstrap;
}

/** Path aliases of the project's tsconfig, as prefixes: `@shared/*` -> `@shared/`. */
function readAliases(root: string): string[] {
  try {
    const text = fs
      .readFileSync(path.join(root, "tsconfig.json"), "utf8")
      .replace(/\/\*[\s\S]*?\*\//g, "")
      .replace(/(^|[^:"'\\])\/\/.*$/gm, "$1")
      .replace(/,(\s*[}\]])/g, "$1");
    const paths = (JSON.parse(text) as { compilerOptions?: { paths?: Record<string, unknown> } })
      .compilerOptions?.paths;
    return Object.keys(paths ?? {}).map((key) => key.replace(/\*$/, ""));
  } catch {
    return [];
  }
}

export interface ScanOptions {
  /** Project root: file paths in the facts are relative to it. */
  root: string;
  /** main.ts (or equivalent), absolute. */
  mainFile?: string;
  aliases?: string[];
}

/** Reads every source file already added to `project`. Split from scanDirectory so tests can feed sources in memory. */
export function scanProject(project: Project, options: ScanOptions): StaticFacts {
  const started = Date.now();
  const aliases = options.aliases ?? readAliases(options.root);
  const relative = (source: SourceFile) =>
    path.relative(options.root, source.getFilePath()).split(path.sep).join("/");

  const facts: StaticFacts = {
    elapsedMs: 0,
    files: 0,
    classes: [],
    modules: [],
    packages: new Map(),
    configKeys: [],
    bootstrap: null,
  };
  const configKeys = new Map<string, ConfigKey>();
  const mainFile = options.mainFile ? path.resolve(options.mainFile) : null;

  for (const source of project.getSourceFiles()) {
    const file = relative(source);
    facts.files += 1;

    const packages = new Map<string, string>();
    for (const declaration of source.getImportDeclarations()) {
      const pkg = packageOf(declaration.getModuleSpecifierValue(), aliases);
      if (!pkg) continue;
      for (const named of declaration.getNamedImports()) {
        packages.set(named.getAliasNode()?.getText() ?? named.getName(), pkg);
      }
      const defaultImport = declaration.getDefaultImport();
      if (defaultImport) packages.set(defaultImport.getText(), pkg);
    }
    facts.packages.set(file, packages);

    for (const cls of source.getClasses()) {
      const name = cls.getName();
      if (!name) continue;
      const line = cls.getNameNode()?.getStartLineNumber() ?? cls.getStartLineNumber();
      facts.classes.push(readClass(cls, name, file, line));
      const mod = readModule(cls, name, file, line);
      if (mod) facts.modules.push(mod);
    }

    readConfigKeys(source, file, configKeys);
    if (mainFile && path.resolve(source.getFilePath()) === mainFile) {
      facts.bootstrap = readBootstrap(source, file);
    }
  }

  facts.configKeys = [...configKeys.values()].sort((a, b) => a.key.localeCompare(b.key));
  facts.elapsedMs = Date.now() - started;
  return facts;
}

const SKIPPED_DIRS = new Set(["node_modules", "__tests__", "__mocks__", "test", "tests", "dist", "coverage"]);
const SKIPPED_FILES = /(\.spec|\.test|\.e2e-spec|\.d)\.ts$/;

/** TypeScript sources under `dir`, leaving out tests, mocks, declarations and build output. */
export function listSourceFiles(dir: string, found: string[] = []): string[] {
  let entries: fs.Dirent[];
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return found;
  }
  for (const entry of entries) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (!SKIPPED_DIRS.has(entry.name) && !entry.name.startsWith(".")) listSourceFiles(full, found);
    } else if (entry.name.endsWith(".ts") && !SKIPPED_FILES.test(entry.name)) {
      found.push(full);
    }
  }
  return found;
}

/** Reads the TypeScript sources under `sourceDir`, leaving tests out. */
export function scanDirectory(sourceDir: string, options: ScanOptions): StaticFacts {
  const started = Date.now();
  const project = new Project({
    skipAddingFilesFromTsConfig: true,
    skipFileDependencyResolution: true,
    skipLoadingLibFiles: true,
    compilerOptions: { experimentalDecorators: true },
  });
  for (const file of listSourceFiles(sourceDir)) project.addSourceFileAtPath(file);
  const facts = scanProject(project, options);
  facts.elapsedMs = Date.now() - started;
  return facts;
}
