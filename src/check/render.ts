import type { Violation } from "../rules/engine";
import type { CheckResult } from "./check";

const at = (violation: Violation) =>
  violation.file ? `${violation.file}${violation.line ? `:${violation.line}` : ""}` : null;

export interface RenderOptions {
  /** Also list the violations the baseline already knows. Default: only count them. */
  showKnown?: boolean;
  /** How many violations of one rule to print before summarizing the rest. Default: 8. */
  perRule?: number;
}

/** The check as text, for a terminal or for an agent to read. */
export function renderCheck(result: CheckResult, options: RenderOptions = {}): string {
  const lines: string[] = [];
  const width = Math.max(...result.targets.map((outcome) => outcome.label.length));

  for (const outcome of result.targets) {
    const label = outcome.label.padEnd(width);
    if (outcome.ok && outcome.map) {
      const modules = outcome.map.modules.filter((mod) => mod.origin !== "core").length;
      lines.push(`${label}  ok      ${modules} modules, ${outcome.map.routes.length} routes, ${(outcome.elapsedMs / 1000).toFixed(1)} s`);
      continue;
    }
    lines.push(`${label}  FAILED`);
    const message = outcome.failure?.message.split("\n")[0] ?? "could not be loaded";
    lines.push(`  ${message}`);
    for (const line of (outcome.failure?.explanation ?? "").split("\n").filter(Boolean)) lines.push(`  ${line}`);
    if (outcome.map) lines.push("  Its rules below were checked against the source, which does not see dynamic modules.");
  }

  const { violations, clean, unknownRules } = result.rules;
  const fresh = violations.filter((violation) => violation.isNew);
  const known = violations.filter((violation) => !violation.isNew);
  const shown = options.showKnown ? violations : fresh;

  if (shown.length > 0) {
    lines.push("", "Rules");
    // A rule that fires hundreds of times is one finding, not hundreds of lines.
    const perRule = options.perRule ?? 8;
    const totals = new Map<string, number>();
    for (const violation of shown) totals.set(violation.rule, (totals.get(violation.rule) ?? 0) + 1);
    const printed = new Map<string, number>();
    for (const violation of shown) {
      const count = (printed.get(violation.rule) ?? 0) + 1;
      printed.set(violation.rule, count);
      if (count > perRule) {
        if (count === perRule + 1) {
          const rest = (totals.get(violation.rule) ?? 0) - perRule;
          lines.push(`         ... and ${rest} more of ${violation.rule}. See them all with --json.`);
        }
        continue;
      }
      const where = at(violation);
      const everywhere = violation.targets.length === result.targets.length;
      lines.push(
        `  ${violation.severity.padEnd(5)}  ${violation.rule}${violation.isNew ? "" : "  (known)"}`,
        `         ${violation.message}`,
        ...(where ? [`         ${where}${everywhere ? "" : `  [${violation.targets.join(", ")}]`}`] : []),
        ...(violation.fix ? [`         Fix: ${violation.fix}`] : []),
      );
    }
  }

  const failedTargets = result.targets.filter((outcome) => !outcome.ok).length;
  const newErrors = fresh.filter((violation) => violation.severity === "error").length;
  const newWarnings = fresh.length - newErrors;
  const summary = [
    failedTargets > 0 ? `${failedTargets} of ${result.targets.length} apps or profiles cannot start` : null,
    newErrors > 0 ? `${newErrors} new ${newErrors === 1 ? "error" : "errors"}` : null,
    newWarnings > 0 ? `${newWarnings} new ${newWarnings === 1 ? "warning" : "warnings"}` : null,
    known.length > 0 ? `${known.length} known (baseline)` : null,
  ].filter(Boolean);

  lines.push("", summary.length > 0 ? `${summary.join(", ")}.` : "Every app starts and no rule is broken.");
  if (clean.length > 0 && violations.length > 0) lines.push(`Clean: ${clean.join(", ")}.`);
  if (result.resolved.length > 0) {
    lines.push(
      `${result.resolved.length} baseline ${result.resolved.length === 1 ? "entry is" : "entries are"} fixed: run \`nest-atlas check --update-baseline\` to shrink the baseline.`,
    );
  }
  if (unknownRules.length > 0) {
    lines.push(`Unknown rules in atlas.config.json, ignored: ${unknownRules.join(", ")}.`);
  }
  return lines.join("\n");
}

/** The check as data, for CI and for the report. */
export function checkToJson(result: CheckResult): object {
  return {
    passed: result.passed,
    targets: result.targets.map((outcome) => ({
      app: outcome.target.app,
      profile: outcome.target.profile,
      ok: outcome.ok,
      elapsedMs: outcome.elapsedMs,
      modules: outcome.map?.modules.filter((mod) => mod.origin !== "core").length ?? null,
      routes: outcome.map?.routes.length ?? null,
      failure: outcome.failure,
    })),
    violations: result.rules.violations,
    clean: result.rules.clean,
    resolved: result.resolved,
    unknownRules: result.rules.unknownRules,
  };
}
