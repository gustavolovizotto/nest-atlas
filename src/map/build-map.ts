import { computeCacheKey, readCachedMap, writeCachedMap } from "../cache/cache";
import type { AppMap } from "../model/app-map";
import type { ProbeFailure, ProbeResult } from "../probe/probe-child";
import { runProbe } from "../probe/run-probe";
import { detectProject, type DetectOptions, type ProjectInfo } from "../project/detect";
import { scanDirectory, type StaticFacts } from "../static/scan";
import { toolVersion } from "../util/version";
import { assembleMap } from "./assemble";

export interface BuildMapOptions extends DetectOptions {
  /** Reuse a stored map when no source file changed. Default: true. */
  useCache?: boolean;
  timeoutMs?: number;
}

export type BuildMapResult =
  | { ok: true; map: AppMap; fromCache: boolean; project: ProjectInfo }
  | { ok: false; failure: ProbeFailure; project: ProjectInfo };

function readSource(project: ProjectInfo): StaticFacts | null {
  if (!project.hasSource) return null;
  try {
    return scanDirectory(project.sourceDir, { root: project.root, mainFile: project.mainFile });
  } catch {
    // Unreadable source must not take the runtime map down with it.
    return null;
  }
}

/**
 * Builds the AppMap of the project at `cwd`.
 *
 * Two engines run: the probe loads the app and asks Nest for its graph; the static engine reads
 * the source. Either one is enough to answer. When the app cannot be loaded, the map is built
 * from the source alone and says so.
 *
 * Throws ProjectDetectionError when the project itself cannot be understood;
 * returns `ok: false` when neither engine produced a module graph.
 */
export async function buildAppMap(options: BuildMapOptions): Promise<BuildMapResult> {
  const project = detectProject(options);
  const version = toolVersion();
  const key = computeCacheKey(project, version);

  // `useCache: false` skips reading only: the fresh map still replaces the stored one.
  if (options.useCache ?? true) {
    const cached = readCachedMap(project, key);
    if (cached) return { ok: true, map: cached, fromCache: true, project };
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
    Promise.resolve().then(() => readSource(project)),
  ]);

  if (!probe.ok && (!facts || facts.modules.length === 0)) {
    return { ok: false, failure: probe, project };
  }

  const map = assembleMap({
    project,
    probe: probe.ok ? probe : null,
    probeFailure: probe.ok ? null : { stage: probe.stage, message: probe.message },
    facts,
    toolVersion: version,
  });
  // A map built without the app is not stored: the next call should try loading it again,
  // since what stopped it (a missing .env, an uninstalled package) lives outside the sources.
  if (probe.ok) writeCachedMap(project, key, map);
  return { ok: true, map, fromCache: false, project };
}
