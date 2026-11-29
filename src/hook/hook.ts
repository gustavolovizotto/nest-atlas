import * as fs from "node:fs";
import * as path from "node:path";
import { runCheck, type CheckResult } from "../check/check";
import { renderCheck } from "../check/render";
import { findProjectRoot } from "../project/detect";

/**
 * The agent's safety net: a Claude Code hook that runs the check when the agent is about to
 * finish, and sends it back to work if this session broke the architecture.
 *
 * It speaks once per problem. If the agent stops again with the same failures, it has made
 * its case to the user and the hook lets it through.
 *
 * Only what the session broke counts. At session start the hook records what is already
 * failing; at the end it blocks only on failures that were not there. An agent asked to fix a
 * typo is never held hostage by a profile that was broken before it arrived.
 */

/** What Claude Code sends a hook on stdin. Only the fields used here. */
export interface HookInput {
  hook_event_name?: string;
  session_id?: string;
  cwd?: string;
}

export interface HookOutcome {
  /** JSON for stdout; null when the hook has nothing to say. */
  output: { decision: "block"; reason: string } | null;
}

const MAX_BLOCKS = 3;

interface SessionState {
  /** Failures that existed when the session started. */
  before: string[];
  /** How many times this session was already sent back. */
  blocks: number;
  /** The failures the session was last sent back for. */
  lastBlocked: string[];
}

/** Every way the check is failing right now, as stable strings. */
export function failuresOf(result: CheckResult): string[] {
  return [
    ...result.targets.filter((outcome) => !outcome.ok).map((outcome) => `start:${outcome.label}`),
    ...result.rules.violations
      .filter((violation) => violation.isNew && violation.severity === "error")
      .map((violation) => `rule:${violation.key}`),
  ].sort();
}

function stateFile(root: string, sessionId: string): string {
  const nodeModules = path.join(root, "node_modules");
  const base = fs.existsSync(nodeModules) ? path.join(nodeModules, ".cache", "nest-atlas") : path.join(root, ".nest-atlas");
  return path.join(base, `hook-${sessionId.replace(/[^A-Za-z0-9_-]+/g, "_").slice(0, 80)}.json`);
}

function readState(file: string): SessionState | null {
  try {
    const stored = JSON.parse(fs.readFileSync(file, "utf8")) as Partial<SessionState>;
    return {
      before: Array.isArray(stored.before) ? stored.before : [],
      blocks: Number(stored.blocks) || 0,
      lastBlocked: Array.isArray(stored.lastBlocked) ? stored.lastBlocked : [],
    };
  } catch {
    return null;
  }
}

function writeState(file: string, state: SessionState): void {
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, JSON.stringify(state));
  } catch {
    // Without state the hook only loses its memory of the session; it must not fail the agent.
  }
}

export async function runHook(input: HookInput, fallbackCwd: string): Promise<HookOutcome> {
  const root = findProjectRoot(input.cwd ?? fallbackCwd);
  const file = stateFile(root, input.session_id ?? "unknown");
  const result = await runCheck({ cwd: root });
  const now = failuresOf(result);
  const state = readState(file);

  // Session start, or a session the hook has not seen before: remember what is already broken.
  if (input.hook_event_name === "SessionStart" || !state) {
    writeState(file, { before: now, blocks: 0, lastBlocked: [] });
    return { output: null };
  }

  const before = new Set(state.before);
  const introduced = now.filter((failure) => !before.has(failure));
  if (introduced.length === 0) {
    // What was broken and got fixed stops being "already broken": breaking it again counts.
    writeState(file, { before: state.before.filter((failure) => now.includes(failure)), blocks: 0, lastBlocked: [] });
    return { output: null };
  }
  // The agent was already told about exactly these failures and is stopping anyway: it has
  // either explained to the user why they stand or cannot fix them. Telling it again changes
  // nothing and costs a turn each time. It is sent back again only if the failures change.
  if (JSON.stringify(introduced) === JSON.stringify(state.lastBlocked)) return { output: null };
  if (state.blocks >= MAX_BLOCKS) return { output: null };

  writeState(file, { ...state, blocks: state.blocks + 1, lastBlocked: introduced });
  const what = introduced.map((failure) =>
    failure.startsWith("start:") ? `${failure.slice(6)} no longer starts` : `new violation of ${failure.slice(5).split("|")[0]}`,
  );
  return {
    output: {
      decision: "block",
      reason:
        `nest-atlas: the architecture check was passing these points when this session started and fails them now: ${what.join("; ")}.\n\n` +
        `${renderCheck(result)}\n\n` +
        "Fix what this session introduced, then run the check tool (or `npx nest-atlas check`) to confirm before finishing. " +
        "If a change was intended and the rule should allow it, say so to the user instead of working around the rule.",
    },
  };
}
