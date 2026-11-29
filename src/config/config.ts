import * as fs from "node:fs";
import * as path from "node:path";
import { z } from "zod";
import { DEFAULT_TARGET, type Target } from "../project/detect";

/**
 * atlas.config.json: what the team declares about its app.
 *  - apps and profiles: every way the project runs (API, worker, each env variant);
 *  - vocabulary: the project's own decorators and what they mean;
 *  - layers and rules: the architecture, as something that can be checked.
 * Everything is optional. Without the file the project is one app with one profile.
 */
export const CONFIG_FILE = "atlas.config.json";

const SeveritySchema = z.enum(["off", "warn", "error"]);
export type Severity = z.infer<typeof SeveritySchema>;

/** `"error"`, or `["error", options]` for rules that take options. */
const RuleSettingSchema = z.union([SeveritySchema, z.tuple([SeveritySchema, z.unknown()])]);

const ProfileSchema = z.object({
  name: z.string().min(1),
  /** Environment variables set while the app is loaded under this profile. */
  env: z.record(z.string(), z.string()).default({}),
});

const AppSchema = z.object({
  name: z.string().min(1),
  /** File that exports the root module, optionally with `#ExportName`. */
  entry: z.string().min(1),
  profiles: z.array(ProfileSchema).min(1).default([{ name: "default", env: {} }]),
});

const HandlerVocabularySchema = z.object({
  /** Decorator name, without the `@`. On a class or on a method. */
  decorator: z.string().min(1),
  kind: z.enum(["event", "cron", "interval", "timeout", "queue", "message", "websocket"]),
  /** Method that does the work, when the decorator sits on the class. */
  method: z.string().default("process"),
});

export const ConfigSchema = z
  .object({
    $schema: z.string().optional(),
    apps: z.array(AppSchema).min(1).optional(),
    vocabulary: z
      .object({
        handlers: z.array(HandlerVocabularySchema).default([]),
        /** Decorators that mark a route as reachable without authentication. */
        publicRoute: z.array(z.string()).default(["Public", "AllowAnonymous", "SkipAuth", "NoAuth", "IsPublic"]),
      })
      .default({ handlers: [], publicRoute: ["Public", "AllowAnonymous", "SkipAuth", "NoAuth", "IsPublic"] }),
    /** Layer name -> folder pattern(s), e.g. `"domain": "src/modules/*"`. */
    layers: z.record(z.string(), z.union([z.string(), z.array(z.string())])).default({}),
    rules: z.record(z.string(), RuleSettingSchema).default({}),
  })
  .strict();

export type AtlasConfig = z.infer<typeof ConfigSchema>;
export type HandlerVocabulary = z.infer<typeof HandlerVocabularySchema>;

export class ConfigError extends Error {
  constructor(
    message: string,
    readonly file: string,
  ) {
    super(message);
    this.name = "ConfigError";
  }
}

export interface LoadedConfig {
  config: AtlasConfig;
  /** Absolute path of the file, or null when the project has none. */
  file: string | null;
}

/** Reads and validates atlas.config.json. A missing file is fine; a broken one is an error worth stopping for. */
export function loadConfig(root: string): LoadedConfig {
  const file = path.join(root, CONFIG_FILE);
  let text: string;
  try {
    text = fs.readFileSync(file, "utf8");
  } catch {
    return { config: ConfigSchema.parse({}), file: null };
  }
  let raw: unknown;
  try {
    // Comments are allowed: a config people maintain by hand needs them.
    raw = JSON.parse(
      text
        .replace(/\/\*[\s\S]*?\*\//g, "")
        .replace(/(^|[^:"'\\])\/\/.*$/gm, "$1")
        .replace(/,(\s*[}\]])/g, "$1"),
    );
  } catch (error) {
    throw new ConfigError(`${CONFIG_FILE} is not valid JSON: ${error instanceof Error ? error.message : error}`, file);
  }
  const parsed = ConfigSchema.safeParse(raw);
  if (!parsed.success) {
    const problems = parsed.error.issues
      .map((issue) => `  - ${issue.path.join(".") || "(root)"}: ${issue.message}`)
      .join("\n");
    throw new ConfigError(`${CONFIG_FILE} has problems:\n${problems}`, file);
  }
  const names = (parsed.data.apps ?? []).map((app) => app.name);
  const repeated = names.find((name, index) => names.indexOf(name) !== index);
  if (repeated) throw new ConfigError(`${CONFIG_FILE}: two apps are named "${repeated}".`, file);
  return { config: parsed.data, file };
}

export interface ResolvedTarget {
  target: Target;
  /** Entry given by the config; undefined lets the project's default be discovered. */
  entry?: string;
  env: Record<string, string>;
}

/** Every app and profile the config declares; a single default target when it declares none. */
export function listTargets(config: AtlasConfig): ResolvedTarget[] {
  if (!config.apps) return [{ target: DEFAULT_TARGET, env: {} }];
  return config.apps.flatMap((app) =>
    app.profiles.map((profile) => ({
      target: { app: app.name, profile: profile.name },
      entry: app.entry,
      env: profile.env,
    })),
  );
}

export const targetLabel = (target: Target) =>
  target.profile === "default" ? target.app : `${target.app} / ${target.profile}`;

/**
 * Picks the target named by `spec` (`worker`, or `worker/batch`). Without a spec, the first one.
 * Throws with the list of what exists when the name matches nothing.
 */
export function resolveTarget(config: AtlasConfig, spec?: string): ResolvedTarget {
  const targets = listTargets(config);
  const first = targets[0];
  if (!first) throw new Error("No app is declared.");
  if (!spec) return first;
  const [app, profile] = spec.split("/").map((part) => part.trim());
  const found = targets.find(
    ({ target }) =>
      target.app.toLowerCase() === app?.toLowerCase() &&
      (profile ? target.profile.toLowerCase() === profile.toLowerCase() : true),
  );
  if (found) return found;
  const available = targets.map(({ target }) => `${target.app}/${target.profile}`).join(", ");
  throw new Error(`No app or profile "${spec}". Declared in ${CONFIG_FILE}: ${available}.`);
}
