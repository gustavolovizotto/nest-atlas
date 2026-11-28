import * as fs from "node:fs";
import * as path from "node:path";
import { buildAppMap } from "../map/build-map";
import type { ProbeFailure } from "../probe/probe-child";
import { generateGuidelines } from "./generate";

export const START_MARK = "<!-- nest-atlas:start -->";
export const END_MARK = "<!-- nest-atlas:end -->";
const CANDIDATE_FILES = ["AGENTS.md", "CLAUDE.md"];

export interface GuidelinesOptions {
  cwd: string;
  entry?: string;
  /** Files to write to, relative to the project root. Default: the agent files that exist, else AGENTS.md. */
  files?: string[];
  /** Compare instead of writing. */
  check: boolean;
  /** Show the block instead of writing. */
  print: boolean;
}

export interface FileOutcome {
  file: string;
  status: "created" | "updated" | "unchanged" | "stale" | "missing";
}

export type GuidelinesResult =
  | { ok: true; block: string; outcomes: FileOutcome[] }
  | { ok: false; failure: ProbeFailure };

function readJson(file: string): Record<string, unknown> | null {
  try {
    return JSON.parse(fs.readFileSync(file, "utf8")) as Record<string, unknown>;
  } catch {
    return null;
  }
}

const TEST_FILE = /(\.spec|\.test|\.e2e-spec)\.[cm]?tsx?$/;
const SKIPPED_DIRS = new Set(["node_modules", "dist", "coverage"]);

/** Test files of the project, as paths relative to its root. Names only: they are never read. */
function listTestFiles(root: string, dir = root, found: string[] = [], depth = 0): string[] {
  let entries: fs.Dirent[];
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return found;
  }
  for (const entry of entries) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (depth < 12 && !SKIPPED_DIRS.has(entry.name) && !entry.name.startsWith(".")) {
        listTestFiles(root, full, found, depth + 1);
      }
    } else if (TEST_FILE.test(entry.name)) {
      found.push(path.relative(root, full).split(path.sep).join("/"));
    }
  }
  return found;
}

function readAliases(root: string): string[] {
  const config = readJson(path.join(root, "tsconfig.json"));
  const options = config?.compilerOptions as { paths?: Record<string, unknown> } | undefined;
  return Object.keys(options?.paths ?? {});
}

function packageManagerOf(root: string): string {
  if (fs.existsSync(path.join(root, "yarn.lock"))) return "yarn";
  if (fs.existsSync(path.join(root, "pnpm-lock.yaml"))) return "pnpm";
  if (fs.existsSync(path.join(root, "bun.lockb")) || fs.existsSync(path.join(root, "bun.lock"))) return "bun run";
  return "npm";
}

/** The generated block inside a file, without the markers; null when the file has none. */
export function extractBlock(content: string): string | null {
  const start = content.indexOf(START_MARK);
  const end = content.indexOf(END_MARK);
  if (start === -1 || end === -1 || end < start) return null;
  return content.slice(start + START_MARK.length, end).trim();
}

/** Puts the block in the file's content, replacing an earlier block or appending at the end. */
export function placeBlock(content: string, block: string): string {
  const wrapped = `${START_MARK}\n${block}\n${END_MARK}`;
  const start = content.indexOf(START_MARK);
  const end = content.indexOf(END_MARK);
  if (start !== -1 && end !== -1 && end > start) {
    return content.slice(0, start) + wrapped + content.slice(end + END_MARK.length);
  }
  const body = content.trimEnd();
  return `${body}${body ? "\n\n" : ""}${wrapped}\n`;
}

const normalize = (text: string) => text.replace(/\r\n/g, "\n").trim();

/**
 * Generates the guidelines block from the app's map and writes it between markers in the
 * project's agent instruction files. Text outside the markers is never touched.
 */
export async function runGuidelines(options: GuidelinesOptions): Promise<GuidelinesResult> {
  const result = await buildAppMap({ cwd: options.cwd, entry: options.entry });
  if (!result.ok) return { ok: false, failure: result.failure };
  const root = result.project.root;
  const pkg = readJson(path.join(root, "package.json"));
  const block = generateGuidelines({
    map: result.map,
    scripts: (pkg?.scripts as Record<string, string> | undefined) ?? {},
    packageManager: packageManagerOf(root),
    aliases: readAliases(root),
    testFiles: listTestFiles(root).sort(),
  });
  if (options.print) return { ok: true, block, outcomes: [] };

  const existing = CANDIDATE_FILES.filter((name) => fs.existsSync(path.join(root, name)));
  const targets = options.files?.length ? options.files : existing.length ? existing : ["AGENTS.md"];

  const outcomes: FileOutcome[] = [];
  for (const name of targets) {
    const file = path.join(root, name);
    const content = fs.existsSync(file) ? fs.readFileSync(file, "utf8") : null;
    const current = content === null ? null : extractBlock(content);
    const upToDate = current !== null && normalize(current) === normalize(block);

    if (options.check) {
      outcomes.push({ file: name, status: upToDate ? "unchanged" : current === null ? "missing" : "stale" });
      continue;
    }
    if (upToDate) {
      outcomes.push({ file: name, status: "unchanged" });
      continue;
    }
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, placeBlock(content ?? "", block));
    outcomes.push({ file: name, status: content === null ? "created" : "updated" });
  }
  return { ok: true, block, outcomes };
}
