import { computeCacheKey, readCachedMap, writeCachedMap } from "../cache/cache";
import type { AppMap } from "../model/app-map";
import { normalizeProbeResult } from "../probe/normalize";
import type { ProbeFailure } from "../probe/probe-child";
import { runProbe } from "../probe/run-probe";
import { detectProject, type DetectOptions, type ProjectInfo } from "../project/detect";
import { toolVersion } from "../util/version";

export interface BuildMapOptions extends DetectOptions {
  /** Reuse a stored map when no source file changed. Default: true. */
  useCache?: boolean;
  timeoutMs?: number;
}

export type BuildMapResult =
  | { ok: true; map: AppMap; fromCache: boolean; project: ProjectInfo }
  | { ok: false; failure: ProbeFailure; project: ProjectInfo };

/**
 * Builds the AppMap of the project at `cwd`.
 * Throws ProjectDetectionError when the project itself cannot be understood;
 * returns `ok: false` when the project was found but its app could not be loaded.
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

  const probe = await runProbe(project, { timeoutMs: options.timeoutMs });
  if (!probe.ok) return { ok: false, failure: probe, project };

  const map = normalizeProbeResult(probe, {
    projectName: project.name,
    projectRoot: project.root,
    loader: project.loader,
    toolVersion: version,
  });
  writeCachedMap(project, key, map);
  return { ok: true, map, fromCache: false, project };
}
