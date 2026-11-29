import * as fs from "node:fs";
import * as path from "node:path";
import type { Violation } from "./engine";

/**
 * The baseline lists the violations the team already knows about. With it, only new ones fail
 * the check, which is what lets a rule be turned on in an app that already breaks it: the file
 * shrinks as the code is cleaned up, and never grows unnoticed.
 */
export const BASELINE_FILE = "atlas.baseline.json";

export function readBaseline(root: string): Set<string> {
  try {
    const stored = JSON.parse(fs.readFileSync(path.join(root, BASELINE_FILE), "utf8")) as { violations?: unknown };
    return new Set(Array.isArray(stored.violations) ? stored.violations.filter((key): key is string => typeof key === "string") : []);
  } catch {
    return new Set();
  }
}

/** Writes the current violations as the new baseline. Returns how many it holds. */
export function writeBaseline(root: string, violations: Violation[]): number {
  const keys = [...new Set(violations.map((violation) => violation.key))].sort();
  const content = {
    note: "Known architecture violations. Only violations not listed here fail `nest-atlas check`. Regenerate with `nest-atlas check --update-baseline`.",
    violations: keys,
  };
  fs.writeFileSync(path.join(root, BASELINE_FILE), `${JSON.stringify(content, null, 2)}\n`);
  return keys.length;
}

/** Baseline entries whose violation no longer exists: the code was fixed and the file can shrink. */
export function resolvedSince(baseline: Set<string>, violations: Violation[]): string[] {
  const current = new Set(violations.map((violation) => violation.key));
  return [...baseline].filter((key) => !current.has(key)).sort();
}
