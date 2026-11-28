/**
 * Runs INSIDE the user's project, as a child process started by run-probe.ts.
 *
 * Rules for this file:
 * - Standalone: only Node builtins. Everything else is resolved from the user's project.
 * - Read-only: boots the app in Nest preview mode, where providers and controllers are
 *   not instantiated, so no database or network connection is opened. Never calls listen().
 * - Reports through a result file, never stdout: the user's app may log while it is imported.
 */
import * as fs from "node:fs";
import { createRequire } from "node:module";
import * as path from "node:path";

export interface ProbeRequest {
  root: string;
  entryFile: string;
  exportName: string;
  outFile: string;
}

export interface ProbeSuccess {
  ok: true;
  nestVersion: string;
  platform: string | null;
  initError: string | null;
  elapsedMs: number;
  /** SerializedGraph as Nest serializes it (nodes, edges, entrypoints, extras). */
  graph: unknown;
  /** Graph node id -> absolute file of the class behind it, when it could be found. */
  files: Record<string, string>;
  /** Module node id -> names of modules it re-exports. */
  reexports: Record<string, string[]>;
}

export interface ProbeFailure {
  ok: false;
  stage: "load-nest" | "load-entry" | "create-app" | "read-graph";
  message: string;
  stack: string[];
}

export type ProbeResult = ProbeSuccess | ProbeFailure;

type AnyClass = abstract new (...args: never[]) => unknown;

function readRequest(): ProbeRequest {
  const raw = process.env.NEST_ATLAS_PROBE_REQUEST;
  if (!raw) throw new Error("NEST_ATLAS_PROBE_REQUEST is not set");
  return JSON.parse(raw) as ProbeRequest;
}

function describeError(error: unknown): { message: string; stack: string[] } {
  if (error instanceof Error) {
    return {
      message: error.message,
      stack: (error.stack ?? "").split("\n").slice(1, 9).map((line) => line.trim()),
    };
  }
  return { message: String(error), stack: [] };
}

/**
 * Maps every class reachable through a loaded CommonJS module's exports to a file.
 * A class re-exported by a barrel shows up in several files; the non-index one wins.
 * Best effort: the static engine is the authority on file and line.
 */
function indexClassFiles(): Map<unknown, string> {
  const index = new Map<unknown, string>();
  const isBarrel = (file: string) => /^index\.[cm]?[jt]sx?$/.test(path.basename(file));
  const consider = (value: unknown, file: string) => {
    if (typeof value !== "function") return;
    const current = index.get(value);
    if (current === undefined || (isBarrel(current) && !isBarrel(file))) index.set(value, file);
  };
  for (const [file, mod] of Object.entries(require.cache)) {
    if (!mod) continue;
    let exported: unknown;
    try {
      exported = mod.exports;
    } catch {
      continue;
    }
    consider(exported, file);
    if (exported && typeof exported === "object") {
      for (const key of Object.keys(exported)) {
        try {
          consider((exported as Record<string, unknown>)[key], file);
        } catch {
          // getter that throws: ignore
        }
      }
    }
  }
  return index;
}

interface WrapperLike {
  id?: string;
  metatype?: unknown;
}
interface ModuleLike {
  id: string;
  metatype?: unknown;
  providers: Map<unknown, WrapperLike>;
  controllers: Map<unknown, WrapperLike>;
  injectables: Map<unknown, WrapperLike>;
  middlewares?: Map<unknown, WrapperLike>;
  exports: Set<unknown>;
}

async function run(request: ProbeRequest): Promise<ProbeResult> {
  const started = Date.now();
  const projectRequire = createRequire(path.join(request.root, "package.json"));

  let core: {
    NestFactory: { create(module: unknown, ...rest: object[]): Promise<NestAppLike> };
    ModulesContainer: AnyClass;
  };
  let SerializedGraph: AnyClass;
  let nestVersion: string;
  try {
    try {
      projectRequire("reflect-metadata");
    } catch {
      // the app's entry will import it, or fail with a clearer message
    }
    core = projectRequire("@nestjs/core");
    SerializedGraph = projectRequire("@nestjs/core/inspector/serialized-graph").SerializedGraph;
    nestVersion = projectRequire("@nestjs/core/package.json").version;
  } catch (error) {
    return { ok: false, stage: "load-nest", ...describeError(error) };
  }

  let rootModule: unknown;
  try {
    const entry = projectRequire(request.entryFile) as Record<string, unknown>;
    rootModule = entry[request.exportName];
    if (!rootModule) {
      const available = Object.keys(entry).join(", ") || "(none)";
      throw new Error(
        `"${request.exportName}" is not exported by ${request.entryFile}. Exports found: ${available}`,
      );
    }
  } catch (error) {
    return { ok: false, stage: "load-entry", ...describeError(error) };
  }

  let app: NestAppLike;
  let initError: string | null = null;
  try {
    const options = { snapshot: true, preview: true, logger: false, abortOnError: false };
    const adapter = httpAdapter(projectRequire);
    app = adapter
      ? await core.NestFactory.create(rootModule, adapter, options)
      : await core.NestFactory.create(rootModule, options);
    try {
      await app.init();
    } catch (error) {
      initError = describeError(error).message;
    }
  } catch (error) {
    return { ok: false, stage: "create-app", ...describeError(error) };
  }

  try {
    const graph: unknown = JSON.parse(String(app.get(SerializedGraph)));
    const container = app.get(core.ModulesContainer) as Map<string, ModuleLike>;
    const classFiles = indexClassFiles();
    const moduleNameByClass = new Map<unknown, string>();
    for (const mod of container.values()) {
      if (typeof mod.metatype === "function") moduleNameByClass.set(mod.metatype, mod.metatype.name);
    }

    const files: Record<string, string> = {};
    const reexports: Record<string, string[]> = {};
    const note = (id: string | undefined, metatype: unknown) => {
      if (!id) return;
      const file = classFiles.get(metatype);
      if (file) files[id] = file;
    };
    for (const mod of container.values()) {
      note(mod.id, mod.metatype);
      for (const collection of [mod.providers, mod.controllers, mod.injectables, mod.middlewares]) {
        if (!collection) continue;
        for (const wrapper of collection.values()) note(wrapper.id, wrapper.metatype);
      }
      const names: string[] = [];
      for (const token of mod.exports) {
        const name = moduleNameByClass.get(token);
        if (name) names.push(name);
      }
      if (names.length > 0) reexports[mod.id] = names;
    }

    let platform: string | null = null;
    try {
      platform = app.getHttpAdapter().getType();
    } catch {
      platform = null;
    }

    await app.close().catch(() => undefined);
    return {
      ok: true,
      nestVersion,
      platform,
      initError,
      elapsedMs: Date.now() - started,
      graph,
      files,
      reexports,
    };
  } catch (error) {
    return { ok: false, stage: "read-graph", ...describeError(error) };
  }
}

/**
 * NestFactory.create() defaults to Express and fails when only Fastify is installed.
 * Returns a Fastify adapter in that case, and nothing when Express is there to be the default.
 */
function httpAdapter(projectRequire: NodeJS.Require): object | null {
  try {
    projectRequire.resolve("@nestjs/platform-express");
    return null;
  } catch {
    // not installed: try Fastify
  }
  try {
    const { FastifyAdapter } = projectRequire("@nestjs/platform-fastify") as {
      FastifyAdapter: new () => object;
    };
    return new FastifyAdapter();
  } catch {
    return null;
  }
}

interface NestAppLike {
  init(): Promise<unknown>;
  close(): Promise<unknown>;
  get(token: unknown): unknown;
  getHttpAdapter(): { getType(): string };
}

async function main(): Promise<void> {
  const request = readRequest();
  let result: ProbeResult;
  try {
    result = await run(request);
  } catch (error) {
    result = { ok: false, stage: "create-app", ...describeError(error) };
  }
  fs.writeFileSync(request.outFile, JSON.stringify(result));
  // Force exit: the user's app may have left timers or handles open at import time.
  process.exit(0);
}

void main();
