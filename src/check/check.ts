import { listTargets, loadConfig, targetLabel, type AtlasConfig } from "../config/config";
import { buildAppMap, readSource } from "../map/build-map";
import type { AppMap } from "../model/app-map";
import { detectProject, findProjectRoot, type Target } from "../project/detect";
import { readBaseline, resolvedSince } from "../rules/baseline";
import { runRules, type RuleRun } from "../rules/engine";
import { RULES } from "../rules/rules";
import type { StaticFacts } from "../static/scan";

/**
 * The central verification: load every app of the project under every profile and report
 * which ones Nest can assemble. A profile nobody runs day to day is checked like the others,
 * which is the point: that is where wiring breaks unnoticed.
 */

export interface TargetOutcome {
  target: Target;
  label: string;
  /** True when Nest assembled the module graph for this app and profile. */
  ok: boolean;
  /** The map of this target. Present even on failure when the source could be read. */
  map: AppMap | null;
  elapsedMs: number;
  failure: { message: string; explanation: string | null } | null;
}

export interface CheckResult {
  root: string;
  config: AtlasConfig;
  configFile: string | null;
  facts: StaticFacts | null;
  targets: TargetOutcome[];
  rules: RuleRun;
  /** Baseline entries whose violation is gone: the baseline can shrink. */
  resolved: string[];
  /** True when every app loads and no rule has a new error. */
  passed: boolean;
}

const MAX_PARALLEL = 4;

/**
 * Turns Nest's "can't resolve dependencies" into where the missing thing actually lives.
 * Nest names the consumer and the missing token; the source says which module provides it.
 */
/** A circular chain of module imports through `start`, read from the decorators. */
function importCycleThrough(start: string, facts: StaticFacts): string[] | null {
  const importsOf = new Map(facts.modules.map((mod) => [mod.name, mod.imports]));
  const walk = (current: string, path: string[]): string[] | null => {
    for (const next of importsOf.get(current) ?? []) {
      if (next === start) return [...path, start];
      if (path.includes(next) || path.length > 8) continue;
      const found = walk(next, [...path, next]);
      if (found) return found;
    }
    return null;
  };
  return walk(start, [start]);
}

export function explainFailure(message: string, facts: StaticFacts | null, label: string): string | null {
  // Two files that import each other leave one of the module classes undefined at the moment
  // the other's @Module() is evaluated. Nest reports the symptom; the source shows the cycle.
  const undefinedImport = /cannot create the (\S+) instance/.exec(message);
  if (undefinedImport?.[1] && facts) {
    const cycle = importCycleThrough(undefinedImport[1], facts);
    const declared = facts.modules.find((mod) => mod.name === undefinedImport[1]);
    if (cycle) {
      return (
        `Circular import between modules: ${cycle.join(" -> ")}` +
        (declared ? ` (${declared.file}:${declared.line})` : "") +
        ". One of them is still undefined when the other is defined. Remove one direction: move what both need " +
        "into a third module or use an event. forwardRef(() => X) on both sides only hides it."
      );
    }
    return "One entry of this module's imports array is undefined when the module is defined. The usual cause is two files importing each other, possibly through a barrel (index.ts).";
  }

  const missing = /argument (\S+) at index \[\d+\] is available in the (\S+) (?:module|context)/.exec(message);
  if (!missing || !facts) return null;
  const [, token, consumerModule] = missing;
  if (!token || !consumerModule) return null;
  const owners = facts.modules.filter((mod) => mod.providers.some((provider) => provider.name === token));
  if (owners.length === 0) {
    return `${token} is not listed in the providers of any module in the source. Register it, or check the token.`;
  }
  const lines = owners.map((owner) => {
    const exported = owner.exports.includes(token);
    return (
      `${token} is provided by ${owner.name} (${owner.file}:${owner.line})` +
      (exported ? "" : `, which does not export it`) +
      `. In ${label}, ${consumerModule} cannot reach it: ` +
      (exported
        ? `${owner.name} is not among the modules ${consumerModule} imports here.`
        : `add it to the exports of ${owner.name} and import ${owner.name} in ${consumerModule}.`)
    );
  });
  return lines.join("\n");
}

async function inBatches<T, R>(items: T[], size: number, run: (item: T) => Promise<R>): Promise<R[]> {
  const results: R[] = [];
  for (let start = 0; start < items.length; start += size) {
    results.push(...(await Promise.all(items.slice(start, start + size).map(run))));
  }
  return results;
}

export interface CheckOptions {
  cwd: string;
  /** Limit the check to one app or one app/profile. */
  app?: string;
  useCache?: boolean;
  timeoutMs?: number;
}

export async function runCheck(options: CheckOptions): Promise<CheckResult> {
  const root = findProjectRoot(options.cwd);
  const { config, file: configFile } = loadConfig(root);
  const all = listTargets(config);
  const wanted = options.app
    ? all.filter(({ target }) => {
        const [app, profile] = (options.app ?? "").split("/").map((part) => part.trim().toLowerCase());
        return target.app.toLowerCase() === app && (!profile || target.profile.toLowerCase() === profile);
      })
    : all;
  if (wanted.length === 0) {
    const available = all.map(({ target }) => `${target.app}/${target.profile}`).join(", ");
    throw new Error(`No app or profile "${options.app}". Declared: ${available}.`);
  }

  // One read of the source serves every profile: the files are the same, only the env differs.
  const first = wanted[0];
  const facts = first
    ? readSource(detectProject({ cwd: root, entry: first.entry, target: first.target, env: first.env }))
    : null;

  const targets = await inBatches(wanted, MAX_PARALLEL, async ({ target }): Promise<TargetOutcome> => {
    const label = targetLabel(target);
    const started = Date.now();
    try {
      const result = await buildAppMap({
        cwd: root,
        app: `${target.app}/${target.profile}`,
        useCache: options.useCache,
        timeoutMs: options.timeoutMs,
        facts,
      });
      const elapsedMs = Date.now() - started;
      if (!result.ok) {
        const { message } = result.failure;
        return { target, label, ok: false, map: null, elapsedMs, failure: { message, explanation: explainFailure(message, facts, label) } };
      }
      const probeFailure = result.map.engine.probeFailure;
      if (probeFailure) {
        return {
          target,
          label,
          ok: false,
          map: result.map,
          elapsedMs,
          failure: { message: probeFailure.message, explanation: explainFailure(probeFailure.message, facts, label) },
        };
      }
      return { target, label, ok: true, map: result.map, elapsedMs, failure: null };
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      return { target, label, ok: false, map: null, elapsedMs: Date.now() - started, failure: { message, explanation: null } };
    }
  });

  const baseline = readBaseline(root);
  const rules = runRules(
    RULES,
    targets.flatMap((outcome) => (outcome.map ? [{ label: outcome.label, map: outcome.map, loaded: outcome.ok }] : [])),
    config,
    baseline,
    wanted.length === all.length,
  );
  const passed =
    targets.every((outcome) => outcome.ok) &&
    !rules.violations.some((violation) => violation.isNew && violation.severity === "error");
  return { root, config, configFile, facts, targets, rules, resolved: resolvedSince(baseline, rules.violations), passed };
}
