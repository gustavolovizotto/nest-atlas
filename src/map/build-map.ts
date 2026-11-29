import { computeCacheKey, readCachedMap, writeCachedMap } from "../cache/cache";
import { loadConfig, resolveTarget, type AtlasConfig } from "../config/config";
import type { AppMap } from "../model/app-map";
import type { ProbeFailure, ProbeResult } from "../probe/probe-child";
import { runProbe } from "../probe/run-probe";
import { detectProject, findProjectRoot, type DetectOptions, type ProjectInfo } from "../project/detect";
import { scanDirectory, type StaticFacts } from "../static/scan";
import { toolVersion } from "../util/version";
import { assembleMap } from "./assemble";

export interface BuildMapOptions extends Omit<DetectOptions, "target" | "env"> {
  /** Reuse a stored map when no source file changed. Default: true. */
  useCache?: boolean;
  timeoutMs?: number;
  /** Which app and profile to map: `worker` or `worker/batch`. Default: the first one declared. */
  app?: string;
  /** Source facts already read, to share one scan between the profiles of a project. */
  facts?: StaticFacts | null;
}

export type BuildMapResult =
  | { ok: true; map: AppMap; fromCache: boolean; project: ProjectInfo; config: AtlasConfig }
  | { ok: false; failure: ProbeFailure; project: ProjectInfo; config: AtlasConfig };

export function readSource(project: ProjectInfo): StaticFacts | null {
  if (!project.hasSource) return null;
  try {
    return scanDirectory(project.sourceDir, { root: project.root, mainFile: project.mainFile });
  } catch {
    // Unreadable source must not take the runtime map down with it.
    return null;
  }
}

/**
 * Builds the AppMap of one app of the project at `cwd`, under one profile.
 *
 * Two engines run: the probe loads the app and asks Nest for its graph; the static engine reads
 * the source. Either one is enough to answer. When the app cannot be loaded, the map is built
 * from the source alone and says so.
 *
 * Throws ProjectDetectionError or ConfigError when the project itself cannot be understood;
 * returns `ok: false` when neither engine produced a module graph.
 */
export async function buildAppMap(options: BuildMapOptions): Promise<BuildMapResult> {
  const root = findProjectRoot(options.cwd);
  const { config } = loadConfig(root);
  const resolved = resolveTarget(config, options.app);
  const project = detectProject({
    cwd: root,
    entry: options.entry ?? resolved.entry,
    loader: options.loader,
    target: resolved.target,
    env: resolved.env,
  });
  const version = toolVersion();
  const key = computeCacheKey(project, version);

  // `useCache: false` skips reading only: the fresh map still replaces the stored one.
  if (options.useCache ?? true) {
    const cached = readCachedMap(project, key);
    if (cached) return { ok: true, map: cached, fromCache: true, project, config };
  }

  const [probe, facts] = await Promise.all([
    project.loader
      ? runProbe(project, { timeoutMs: options.timeoutMs })
      : Promise.resolve<ProbeResult>({
          ok: false,
          stage: "load-entry",
          message: project.loaderProblem ?? "No way to load the app was found.",
          stack: [],
        }),
    Promise.resolve().then(() => (options.facts !== undefined ? options.facts : readSource(project))),
  ]);

  if (!probe.ok && (!facts || facts.modules.length === 0)) {
    return { ok: false, failure: probe, project, config };
  }

  const map = assembleMap({
    project,
    config,
    probe: probe.ok ? probe : null,
    probeFailure: probe.ok ? null : { stage: probe.stage, message: probe.message },
    facts,
    toolVersion: version,
  });
  // A map built without the app is not stored: the next call should try loading it again,
  // since what stopped it (a missing .env, an uninstalled package) lives outside the sources.
  if (probe.ok) writeCachedMap(project, key, map);
  return { ok: true, map, fromCache: false, project, config };
}
