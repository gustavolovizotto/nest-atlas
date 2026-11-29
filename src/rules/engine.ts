import type { AtlasConfig, Severity } from "../config/config";
import type { AppMap, AppModule } from "../model/app-map";

/**
 * Architecture rules: each one reads the map and reports where the app departs from what the
 * team declared. A rule states a fact, why it matters and how to fix it; whether it is an
 * error, a warning or off is the team's choice in atlas.config.json.
 */

/** What a rule reports, before severity and bookkeeping are attached. */
export interface Finding {
  /**
   * Identifies this violation across runs, for the baseline. Built from names, never from line
   * numbers, so moving code does not turn a known violation into a new one.
   */
  subject: string;
  message: string;
  file: string | null;
  line: number | null;
  fix: string | null;
}

export interface Violation extends Finding {
  rule: string;
  severity: "warn" | "error";
  why: string;
  /** `rule|subject`: the baseline entry. */
  key: string;
  /** Apps and profiles where it shows up. */
  targets: string[];
  /** False when the baseline already lists it. */
  isNew: boolean;
}

export interface RuleInput {
  map: AppMap;
  config: AtlasConfig;
  layers: LayerIndex;
  /** The rule's options from the config, unvalidated. */
  options: unknown;
}

export interface CrossInput {
  /** Maps of every app and profile that could be loaded. */
  maps: { label: string; map: AppMap }[];
  config: AtlasConfig;
  layers: LayerIndex;
  options: unknown;
}

export interface Rule {
  name: string;
  /** Severity when the config does not mention the rule. */
  defaultSeverity: Severity;
  why: string;
  /** Checked on the map of each app and profile. */
  run?(input: RuleInput): Finding[];
  /** Checked once over all maps, for facts that only hold across apps. */
  runAcross?(input: CrossInput): Finding[];
}

/** `*` matches within a path segment or a name, `**` across segments. */
export function globToRegExp(pattern: string): RegExp {
  const escaped = pattern
    .split("**")
    .map((part) =>
      part
        .split("*")
        .map((piece) => piece.replace(/[.+?^${}()|[\]\\]/g, "\\$&"))
        .join("[^/]*"),
    )
    .join(".*");
  return new RegExp(`^${escaped}$`);
}

export const matchesAny = (value: string, patterns: string[]) =>
  patterns.some((pattern) => globToRegExp(pattern).test(value));

export interface LayerIndex {
  names: string[];
  /** Layer a file belongs to, or null when no pattern covers it. */
  of(file: string | null): string | null;
  ofModule(mod: AppModule): string | null;
}

/** Layers are folders: a file belongs to the layer whose pattern matches the start of its path. */
export function buildLayers(config: AtlasConfig): LayerIndex {
  const entries = Object.entries(config.layers).map(([name, patterns]) => ({
    name,
    matchers: (Array.isArray(patterns) ? patterns : [patterns]).map((pattern) => {
      const source = globToRegExp(pattern.replace(/\/+$/, "")).source.replace(/\$$/, "");
      return new RegExp(`${source}(/|$)`);
    }),
  }));
  const of = (file: string | null) =>
    file ? (entries.find((entry) => entry.matchers.some((matcher) => matcher.test(file)))?.name ?? null) : null;
  return { names: entries.map((entry) => entry.name), of, ofModule: (mod) => of(mod.file) };
}

/** Severity and options of a rule: what the config says, else the rule's default. */
export function settingOf(config: AtlasConfig, rule: Rule): { severity: Severity; options: unknown } {
  const setting = config.rules[rule.name];
  if (setting === undefined) return { severity: rule.defaultSeverity, options: undefined };
  return Array.isArray(setting) ? { severity: setting[0], options: setting[1] } : { severity: setting, options: undefined };
}

export interface RuleRun {
  violations: Violation[];
  /** Rules that ran and found nothing. */
  clean: string[];
  /** Names in the config that are not rules: usually a typo. */
  unknownRules: string[];
}

export interface CheckedMap {
  label: string;
  map: AppMap;
  /** False when the app could not be loaded and the map was read from the source alone. */
  loaded: boolean;
}

export function runRules(
  rules: Rule[],
  maps: CheckedMap[],
  config: AtlasConfig,
  baseline: Set<string>,
  /** False when only some apps were checked: facts about "no app at all" cannot be established then. */
  complete = true,
): RuleRun {
  const layers = buildLayers(config);
  const byKey = new Map<string, Violation>();
  const clean: string[] = [];

  for (const rule of rules) {
    const { severity, options } = settingOf(config, rule);
    if (severity === "off") continue;
    let found = 0;
    const record = (finding: Finding, label: string | null) => {
      found += 1;
      const key = `${rule.name}|${finding.subject}`;
      const existing = byKey.get(key);
      if (existing) {
        if (label && !existing.targets.includes(label)) existing.targets.push(label);
        return;
      }
      byKey.set(key, {
        ...finding,
        rule: rule.name,
        severity,
        why: rule.why,
        key,
        targets: label ? [label] : maps.map((entry) => entry.label),
        isNew: !baseline.has(key),
      });
    };
    if (rule.run) {
      // An app that cannot start is checked against its source: that is when the developer most
      // needs the rules, and what the decorators say is enough for them. Dynamic modules are
      // not visible there, which the check says next to the app's failure.
      for (const { label, map } of maps) {
        for (const finding of rule.run({ map, config, layers, options })) record(finding, label);
      }
    }
    if (rule.runAcross && !complete) continue;
    if (rule.runAcross && maps.length > 0) {
      for (const finding of rule.runAcross({ maps, config, layers, options })) record(finding, null);
    }
    if (found === 0) clean.push(rule.name);
  }

  const known = new Set(rules.map((rule) => rule.name));
  const order = { error: 0, warn: 1 };
  return {
    violations: [...byKey.values()].sort(
      (a, b) => order[a.severity] - order[b.severity] || a.rule.localeCompare(b.rule) || a.subject.localeCompare(b.subject),
    ),
    clean,
    unknownRules: Object.keys(config.rules).filter((name) => !known.has(name)),
  };
}
