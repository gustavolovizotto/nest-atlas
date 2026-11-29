import * as fs from "node:fs";
import { createRequire } from "node:module";
import * as path from "node:path";
import { detectProject } from "../project/detect";

/**
 * Optional pieces for teams that use Claude Code: the hook that runs the check when the agent
 * finishes, and the skill that writes the architecture review. Both are plain files in the
 * project's `.claude/` folder, meant to be committed so the whole team gets them.
 */

export interface SetupResult {
  file: string;
  status: "created" | "updated" | "unchanged";
  warning: string | null;
}

/** The command that runs this CLI from the project: its own install when there is one. */
function cliCommand(root: string): { command: string; warning: string | null } {
  try {
    createRequire(path.join(root, "package.json")).resolve("nest-atlas/package.json");
    return { command: "node ./node_modules/nest-atlas/dist/cli/index.js", warning: null };
  } catch {
    const cli = path.join(__dirname, "index.js").split(path.sep).join("/");
    return {
      command: `node "${cli}"`,
      warning:
        "nest-atlas is not installed in this project, so the hook points at this machine's copy. " +
        "Install it as a dev dependency and run this again before committing .claude/settings.json.",
    };
  }
}

interface HookEntry {
  matcher?: string;
  hooks?: { type?: string; command?: string }[];
}

/**
 * Registers the hook for SessionStart (to record what is already failing) and Stop (to hold
 * the agent only for what the session broke). Other hooks in the file are left as they are.
 */
export function installHook(options: { cwd: string }): SetupResult {
  const root = detectProject({ cwd: options.cwd }).root;
  const file = path.join(root, ".claude", "settings.json");
  const { command, warning } = cliCommand(root);
  const hookCommand = `${command} hook`;

  let settings: Record<string, unknown> = {};
  const exists = fs.existsSync(file);
  if (exists) {
    try {
      settings = JSON.parse(fs.readFileSync(file, "utf8")) as Record<string, unknown>;
    } catch {
      throw new Error(`${file} is not valid JSON. Fix or remove it, then run this again; it was not changed.`);
    }
  }
  const hooks = { ...((settings.hooks as Record<string, HookEntry[]> | undefined) ?? {}) };
  let changed = false;
  for (const event of ["SessionStart", "Stop"]) {
    const entries = [...(hooks[event] ?? [])];
    const ours = (entry: HookEntry) => (entry.hooks ?? []).some((hook) => /nest-atlas.* hook$/.test(hook.command ?? ""));
    const current = entries.find(ours);
    if (current?.hooks?.some((hook) => hook.command === hookCommand)) continue;
    const next = entries.filter((entry) => !ours(entry));
    next.push({ hooks: [{ type: "command", command: hookCommand }] });
    hooks[event] = next;
    changed = true;
  }
  if (!changed) return { file, status: "unchanged", warning };
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, `${JSON.stringify({ ...settings, hooks }, null, 2)}\n`);
  return { file, status: exists ? "updated" : "created", warning };
}

/** Copies the review skill into the project, where Claude Code discovers it. */
export function installSkill(options: { cwd: string }): SetupResult {
  const root = detectProject({ cwd: options.cwd }).root;
  const source = path.join(__dirname, "..", "..", "skills", "atlas-review", "SKILL.md");
  const file = path.join(root, ".claude", "skills", "atlas-review", "SKILL.md");
  const content = fs.readFileSync(source, "utf8");
  const exists = fs.existsSync(file);
  if (exists && fs.readFileSync(file, "utf8") === content) return { file, status: "unchanged", warning: null };
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, content);
  return { file, status: exists ? "updated" : "created", warning: null };
}
