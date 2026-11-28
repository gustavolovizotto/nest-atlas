import * as fs from "node:fs";
import { createRequire } from "node:module";
import * as path from "node:path";

export type LoaderKind = "ts-node" | "dist";

export interface ProjectInfo {
  /** Absolute path of the directory holding package.json. */
  root: string;
  name: string;
  /** Absolute path of the file that exports the root module. */
  entryFile: string;
  exportName: string;
  loader: LoaderKind;
  /** Extra `node` arguments needed to load the entry file. */
  nodeArgs: string[];
  /** Extra environment variables for the probe process. */
  env: Record<string, string>;
  /** Directories whose contents decide whether a cached map is still valid. */
  sourceRoots: string[];
}

export interface DetectOptions {
  cwd: string;
  /** `path/to/file.ts` or `path/to/file.ts#ExportName`; overrides discovery. */
  entry?: string;
  /** Force a loader instead of picking one. */
  loader?: LoaderKind;
}

export class ProjectDetectionError extends Error {
  constructor(
    message: string,
    readonly hint: string,
  ) {
    super(message);
    this.name = "ProjectDetectionError";
  }
}

function readJson(file: string): Record<string, unknown> | null {
  try {
    // Config files may carry comments (tsconfig, nest-cli); strip them before parsing.
    const text = fs
      .readFileSync(file, "utf8")
      .replace(/\/\*[\s\S]*?\*\//g, "")
      .replace(/(^|[^:"'\\])\/\/.*$/gm, "$1")
      .replace(/,(\s*[}\]])/g, "$1");
    return JSON.parse(text) as Record<string, unknown>;
  } catch {
    return null;
  }
}

function findRoot(cwd: string): string {
  let dir = path.resolve(cwd);
  for (;;) {
    if (fs.existsSync(path.join(dir, "package.json"))) return dir;
    const parent = path.dirname(dir);
    if (parent === dir) {
      throw new ProjectDetectionError(
        `No package.json found in ${cwd} or any parent directory.`,
        "Run nest-atlas from inside a NestJS project.",
      );
    }
    dir = parent;
  }
}

function tryResolve(root: string, specifier: string): string | null {
  try {
    return createRequire(path.join(root, "package.json")).resolve(specifier);
  } catch {
    return null;
  }
}

function sourceRootOf(root: string): string {
  const nestCli = readJson(path.join(root, "nest-cli.json"));
  const sourceRoot = typeof nestCli?.sourceRoot === "string" ? nestCli.sourceRoot : "src";
  return path.join(root, sourceRoot);
}

function outDirOf(root: string): string {
  for (const file of ["tsconfig.build.json", "tsconfig.json"]) {
    const config = readJson(path.join(root, file));
    const options = config?.compilerOptions as Record<string, unknown> | undefined;
    if (typeof options?.outDir === "string") return path.resolve(root, options.outDir);
  }
  return path.join(root, "dist");
}

function hasPathAliases(root: string): boolean {
  const options = readJson(path.join(root, "tsconfig.json"))?.compilerOptions as
    | Record<string, unknown>
    | undefined;
  return Boolean(options?.paths);
}

export function detectProject(options: DetectOptions): ProjectInfo {
  const root = findRoot(options.cwd);
  const pkg = readJson(path.join(root, "package.json")) ?? {};
  const name = typeof pkg.name === "string" ? pkg.name : path.basename(root);

  if (!tryResolve(root, "@nestjs/core")) {
    throw new ProjectDetectionError(
      `@nestjs/core is not installed in ${root}.`,
      "Install the project's dependencies first, or run nest-atlas from the NestJS project root.",
    );
  }

  const [entryPath, entryExport] = (options.entry ?? "").split("#");
  const exportName = entryExport || "AppModule";
  const sourceRoot = sourceRootOf(root);
  const outDir = outDirOf(root);

  const sourceEntry = entryPath
    ? path.resolve(root, entryPath)
    : path.join(sourceRoot, "app.module.ts");
  const distCandidates = entryPath
    ? [path.resolve(root, entryPath)]
    : [path.join(outDir, "app.module.js"), path.join(outDir, "src", "app.module.js")];

  const tsNodeRegister = tryResolve(root, "ts-node/register");
  const canUseTsNode =
    tsNodeRegister !== null && /\.[cm]?tsx?$/.test(sourceEntry) && fs.existsSync(sourceEntry);
  const distEntry = distCandidates.find((file) => /\.[cm]?js$/.test(file) && fs.existsSync(file));

  const wanted = options.loader ?? (canUseTsNode ? "ts-node" : distEntry ? "dist" : undefined);

  if (wanted === "ts-node" && canUseTsNode && tsNodeRegister) {
    const nodeArgs = ["-r", tsNodeRegister];
    const pathsRegister = hasPathAliases(root) ? tryResolve(root, "tsconfig-paths/register") : null;
    if (pathsRegister) nodeArgs.push("-r", pathsRegister);
    return {
      root,
      name,
      entryFile: sourceEntry,
      exportName,
      loader: "ts-node",
      nodeArgs,
      // Type errors are the compiler's job; the probe only needs the code to run.
      env: { TS_NODE_TRANSPILE_ONLY: "1" },
      sourceRoots: [sourceRoot],
    };
  }

  if (wanted === "dist" && distEntry) {
    return {
      root,
      name,
      entryFile: distEntry,
      exportName,
      loader: "dist",
      nodeArgs: [],
      env: {},
      sourceRoots: [path.dirname(distEntry)],
    };
  }

  throw new ProjectDetectionError(
    `Could not find a way to load the root module of ${name}.`,
    [
      `Looked for ${path.relative(root, sourceEntry)} (needs ts-node installed in the project)`,
      `and for a compiled build at ${distCandidates.map((f) => path.relative(root, f)).join(" or ")}.`,
      "Pass --entry <file>#<ExportName> if the root module lives elsewhere, or build the project first.",
    ].join(" "),
  );
}
