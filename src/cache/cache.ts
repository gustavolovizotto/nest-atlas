import { createHash } from "node:crypto";
import * as fs from "node:fs";
import * as path from "node:path";
import { APP_MAP_SCHEMA_VERSION, AppMapSchema, type AppMap } from "../model/app-map";
import type { ProjectInfo } from "../project/detect";

const SOURCE_EXTENSIONS = new Set([".ts", ".mts", ".cts", ".js", ".mjs", ".cjs", ".json"]);
const SKIPPED_DIRS = new Set(["node_modules", ".git", "coverage"]);
const CONFIG_FILES = ["atlas.config.json", "package.json", "tsconfig.json", "tsconfig.build.json", "nest-cli.json"];

function listSourceFiles(dir: string, found: string[] = []): string[] {
  let entries: fs.Dirent[];
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return found;
  }
  for (const entry of entries) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (!SKIPPED_DIRS.has(entry.name)) listSourceFiles(full, found);
    } else if (SOURCE_EXTENSIONS.has(path.extname(entry.name))) {
      found.push(full);
    }
  }
  return found;
}

/**
 * Fingerprint of everything that can change the map: the tool itself, how the app is loaded,
 * the installed Nest version, the project's config files and every source file's content.
 */
/**
 * Content hash of a file, remembered while its size and modification time do not change.
 * Every profile of a project reads the same sources: without this each one would read them again.
 */
const fileHashes = new Map<string, { stamp: string; hash: string }>();

function hashFile(file: string): string | null {
  try {
    const stat = fs.statSync(file);
    const stamp = `${stat.size}:${stat.mtimeMs}`;
    const known = fileHashes.get(file);
    if (known?.stamp === stamp) return known.hash;
    const hash = createHash("sha256").update(fs.readFileSync(file)).digest("hex");
    fileHashes.set(file, { stamp, hash });
    return hash;
  } catch {
    return null;
  }
}

export function computeCacheKey(project: ProjectInfo, toolVersion: string): string {
  const hash = createHash("sha256");
  hash.update(
    JSON.stringify([
      toolVersion,
      APP_MAP_SCHEMA_VERSION,
      project.loader,
      path.relative(project.root, project.entryFile),
      project.exportName,
      project.target,
      Object.entries(project.profileEnv).sort(),
    ]),
  );
  const files = [
    ...CONFIG_FILES.map((name) => path.join(project.root, name)),
    path.join(project.root, "node_modules", "@nestjs", "core", "package.json"),
    ...project.sourceRoots.flatMap((dir) => listSourceFiles(dir)).sort(),
  ];
  for (const file of files) {
    const content = hashFile(file);
    if (content === null) continue;
    hash.update(path.relative(project.root, file));
    hash.update("\0");
    hash.update(content);
    hash.update("\0");
  }
  return hash.digest("hex");
}

export function cacheFileOf(project: ProjectInfo): string {
  const nodeModules = path.join(project.root, "node_modules");
  const base = fs.existsSync(nodeModules)
    ? path.join(nodeModules, ".cache", "nest-atlas")
    : path.join(project.root, ".nest-atlas");
  // One stored map per app and profile: they are different graphs of the same source.
  const { app, profile } = project.target;
  const safe = (text: string) => text.replace(/[^A-Za-z0-9_.-]+/g, "_");
  return path.join(base, "app-map." + safe(app) + "." + safe(profile) + ".json");
}

export function readCachedMap(project: ProjectInfo, key: string): AppMap | null {
  try {
    const stored = JSON.parse(fs.readFileSync(cacheFileOf(project), "utf8")) as {
      key?: unknown;
      map?: unknown;
    };
    if (stored.key !== key) return null;
    const parsed = AppMapSchema.safeParse(stored.map);
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

export function writeCachedMap(project: ProjectInfo, key: string, map: AppMap): void {
  const file = cacheFileOf(project);
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, JSON.stringify({ key, map }));
  } catch {
    // A cache that cannot be written only costs time on the next run.
  }
}
