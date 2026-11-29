#!/usr/bin/env node
import * as fs from "node:fs";
import * as path from "node:path";
import { parseArgs } from "node:util";
import { runCheck } from "../check/check";
import { checkToJson, renderCheck } from "../check/render";
import { ConfigError } from "../config/config";
import { suggestConfig } from "../config/suggest";
import { runGuidelines } from "../guidelines/apply";
import { buildAppMap } from "../map/build-map";
import { serveStdio } from "../mcp/server";
import { checkNotes, loadNotes } from "../notes/store";
import { ProjectDetectionError } from "../project/detect";
import { summarizeFacts } from "../report/metrics";
import { AnalysisError, buildReport, renderReport } from "../report/report";
import { BASELINE_FILE, writeBaseline } from "../rules/baseline";
import { toolVersion } from "../util/version";
import { runHook, type HookInput } from "../hook/hook";
import { installHook, installSkill } from "./agent-setup";
import { runDoctor } from "./doctor";
import { initProject } from "./init";
import { renderFailure, renderSummary } from "./render";

const HELP = `nest-atlas ${toolVersion()}
The architecture of your NestJS app, checked in seconds.

Usage:
  nest-atlas check             Load every app and profile, apply the architecture rules
  nest-atlas report            Write an interactive HTML report of the architecture
  nest-atlas init [--print]    Register the MCP server in this project's .mcp.json
  nest-atlas init --config     Write a starting atlas.config.json from what the source shows
  nest-atlas init --hook       Claude Code: run the check when the agent finishes, and send it
                               back if the session broke the architecture
  nest-atlas init --skill      Claude Code: install the atlas-review skill (written review)
  nest-atlas mcp               Start the MCP server on stdio (what your AI agent runs)
  nest-atlas map [options]     Print a map of the app in the current directory
  nest-atlas doctor            Check that this project can be mapped, and what to fix if not
  nest-atlas guidelines        Write how this app is wired into AGENTS.md / CLAUDE.md, for AI agents
  nest-atlas notes [--check]   List the team notes in .atlas/notes/ and flag orphaned ones

Options:
  --cwd <dir>        Project directory (default: current directory)
  --app <name>       App, or app/profile, declared in atlas.config.json (default: all for
                     check, the first one elsewhere)
  --entry <file>     File that exports the root module, optionally with #ExportName
                     (default: <sourceRoot>/app.module.ts#AppModule)
  --json             check, map: print the result as JSON
  --no-cache         check, map: ignore the stored maps and load the app again
  --timeout <ms>     check, map: give up loading an app after this long (default: 60000)
  --update-baseline  check: record the current violations as known, so only new ones fail
  --all              check: also list the violations the baseline already knows
  --out <file>       report: where to write the HTML (default: atlas-report.html)
  --facts            report: print the facts as JSON instead of writing the HTML
  --analysis <file>  report: include a written review (JSON produced by the atlas-review skill)
  --print            init, guidelines: show what would be written without writing it
  --check            guidelines: exit 1 if the block in the files is missing or out of date
                     notes: exit 1 if a note points at something that no longer exists
  --file <name>      guidelines: file to write to; repeat for several
                     (default: AGENTS.md and CLAUDE.md if present, else AGENTS.md)
  -h, --help         Show this help
  -v, --version      Show the version

Apps are loaded in NestJS preview mode: providers and controllers are not
instantiated, nothing listens on a port, and no database connection is opened.`;

interface Flags {
  cwd: string;
  app?: string;
  entry?: string;
  json: boolean;
  useCache: boolean;
  timeoutMs?: number;
  updateBaseline: boolean;
  all: boolean;
  print: boolean;
  out?: string;
  facts: boolean;
  analysis?: string;
  config: boolean;
  hook: boolean;
  skill: boolean;
  check: boolean;
  files?: string[];
}

async function check(flags: Flags): Promise<number> {
  const result = await runCheck({ cwd: flags.cwd, app: flags.app, useCache: flags.useCache, timeoutMs: flags.timeoutMs });
  if (flags.updateBaseline) {
    const count = writeBaseline(result.root, result.rules.violations);
    console.log(`${BASELINE_FILE} now lists ${count} known ${count === 1 ? "violation" : "violations"}. Commit it.`);
    return result.targets.every((outcome) => outcome.ok) ? 0 : 1;
  }
  console.log(flags.json ? JSON.stringify(checkToJson(result), null, 2) : renderCheck(result, { showKnown: flags.all }));
  return result.passed ? 0 : 1;
}

function init(flags: Flags): number {
  if (flags.hook || flags.skill) {
    const results = [flags.hook ? installHook({ cwd: flags.cwd }) : null, flags.skill ? installSkill({ cwd: flags.cwd }) : null];
    for (const result of results) {
      if (!result) continue;
      const verb = { created: "Created", updated: "Updated", unchanged: "Already up to date:" }[result.status];
      console.log(verb + " " + result.file);
      if (result.warning) console.log("Note: " + result.warning);
    }
    console.log("Commit the .claude folder so the team gets it, and restart your agent in this project.");
    return 0;
  }
  if (flags.config) {
    const suggested = suggestConfig({ cwd: flags.cwd, print: flags.print });
    if (suggested.status === "printed") console.log(suggested.text);
    else if (suggested.status === "exists") console.log(suggested.file + " already exists; it was not changed. Use --print to see a fresh draft.");
    else console.log("Created " + suggested.file + ". Review the apps, layers and rules, then run: npx nest-atlas check");
    return 0;
  }
  const result = initProject({ cwd: flags.cwd, print: flags.print });
  const snippet = JSON.stringify({ mcpServers: { "nest-atlas": result.entry } }, null, 2);
  const messages: Record<typeof result.status, string> = {
    created: `Created ${result.file} with the nest-atlas server.`,
    updated: `Added the nest-atlas server to ${result.file}.`,
    unchanged: `${result.file} already has the nest-atlas server.`,
    printed: `Would write to ${result.file}:\n${snippet}`,
  };
  console.log(messages[result.status]);
  if (result.warning) console.log(`\nNote: ${result.warning}`);
  if (result.status !== "printed") {
    console.log("\nRestart your AI agent in this project so it picks up the new server.");
  }
  return 0;
}

/** Entry point of the Claude Code hook: the event arrives as JSON on stdin, the decision leaves as JSON on stdout. */
async function hook(flags: Flags): Promise<number> {
  let input: HookInput = {};
  try {
    input = JSON.parse(fs.readFileSync(0, "utf8")) as HookInput;
  } catch {
    // No event on stdin: behave as a Stop hook of an unknown session.
  }
  try {
    const outcome = await runHook(input, flags.cwd);
    if (outcome.output) console.log(JSON.stringify(outcome.output));
  } catch {
    // A hook that cannot run must never stop the agent from finishing.
  }
  return 0;
}

async function report(flags: Flags): Promise<number> {
  const { data, root } = await buildReport({
    cwd: flags.cwd,
    useCache: flags.useCache,
    timeoutMs: flags.timeoutMs,
    analysisFile: flags.analysis,
  });
  if (flags.facts) {
    console.log(JSON.stringify(summarizeFacts(data), null, 2));
    return 0;
  }
  const file = path.resolve(root, flags.out ?? "atlas-report.html");
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, renderReport(data));
  const fresh = data.violations.filter((violation) => violation.isNew).length;
  console.log("Wrote " + file);
  console.log(
    data.targets.filter((target) => target.ok).length + " of " + data.targets.length + " apps start, " +
      fresh + " new and " + (data.violations.length - fresh) + " known violations" +
      (data.analysis ? ", with a written review." : "."),
  );
  return 0;
}

async function notes(flags: Flags): Promise<number> {
  const result = await buildAppMap({ cwd: flags.cwd, entry: flags.entry, app: flags.app });
  if (!result.ok) {
    console.error(renderFailure(result.failure));
    return 1;
  }
  const checked = checkNotes(result.map, loadNotes(result.project.root));
  const orphans = checked.filter(({ orphan }) => orphan !== null);
  if (checked.length === 0) {
    console.log("No team notes in .atlas/notes/. Agents add them with the add_note tool.");
    return 0;
  }
  for (const { note, orphan } of checked) {
    console.log(`${orphan ? "[ORPHAN]" : "[  ok  ]"} ${note.anchor}: ${note.title} (${note.file})`);
    if (orphan) {
      const closest = orphan.suggestions.length ? ` Closest now: ${orphan.suggestions.join(", ")}.` : "";
      console.log(`         ${orphan.reason}${closest}`);
    }
  }
  console.log(
    orphans.length > 0
      ? `\n${orphans.length} of ${checked.length} notes point at something that no longer exists. Change their \`anchor:\` line or delete them.`
      : `\n${checked.length} ${checked.length === 1 ? "note" : "notes"}, all anchored to something that exists.`,
  );
  return flags.check && orphans.length > 0 ? 1 : 0;
}

async function guidelines(flags: Flags): Promise<number> {
  const result = await runGuidelines({
    cwd: flags.cwd,
    entry: flags.entry,
    files: flags.files,
    check: flags.check,
    print: flags.print,
  });
  if (!result.ok) {
    console.error(renderFailure(result.failure));
    return 1;
  }
  if (flags.print) {
    console.log(result.block);
    return 0;
  }
  const messages = {
    created: "created with the guidelines block",
    updated: "guidelines block updated",
    unchanged: "already up to date",
    stale: "OUT OF DATE: the app changed since the block was generated",
    missing: "MISSING: no nest-atlas block in this file",
  };
  for (const outcome of result.outcomes) console.log(`${outcome.file}: ${messages[outcome.status]}`);
  const failed = result.outcomes.some((outcome) => outcome.status === "stale" || outcome.status === "missing");
  if (failed) {
    console.log();
    console.log("Run `npx nest-atlas guidelines` and commit the result.");
  }
  return failed ? 1 : 0;
}

async function map(flags: Flags): Promise<number> {
  const result = await buildAppMap({
    cwd: flags.cwd,
    entry: flags.entry,
    app: flags.app,
    useCache: flags.useCache,
    timeoutMs: flags.timeoutMs,
  });
  if (!result.ok) {
    console.error(renderFailure(result.failure));
    return 1;
  }
  console.log(flags.json ? JSON.stringify(result.map, null, 2) : renderSummary(result.map, result.fromCache));
  return 0;
}

async function main(argv: string[]): Promise<number> {
  const { values, positionals } = parseArgs({
    args: argv,
    allowPositionals: true,
    options: {
      json: { type: "boolean", default: false },
      "no-cache": { type: "boolean", default: false },
      "update-baseline": { type: "boolean", default: false },
      all: { type: "boolean", default: false },
      print: { type: "boolean", default: false },
      out: { type: "string" },
      facts: { type: "boolean", default: false },
      analysis: { type: "string" },
      config: { type: "boolean", default: false },
      hook: { type: "boolean", default: false },
      skill: { type: "boolean", default: false },
      check: { type: "boolean", default: false },
      file: { type: "string", multiple: true },
      app: { type: "string" },
      entry: { type: "string" },
      cwd: { type: "string" },
      timeout: { type: "string" },
      help: { type: "boolean", short: "h", default: false },
      version: { type: "boolean", short: "v", default: false },
    },
  });

  if (values.version) {
    console.log(toolVersion());
    return 0;
  }
  const command = positionals[0];
  if (values.help || !command) {
    console.log(HELP);
    return values.help ? 0 : 1;
  }

  const timeoutMs = values.timeout ? Number(values.timeout) : undefined;
  if (timeoutMs !== undefined && !(timeoutMs > 0)) {
    console.error(`--timeout expects a positive number of milliseconds, got "${values.timeout}".`);
    return 1;
  }
  const flags: Flags = {
    cwd: values.cwd ?? process.cwd(),
    app: values.app,
    entry: values.entry,
    json: values.json,
    useCache: !values["no-cache"],
    timeoutMs,
    updateBaseline: values["update-baseline"],
    all: values.all,
    print: values.print,
    out: values.out,
    facts: values.facts,
    analysis: values.analysis,
    config: values.config,
    hook: values.hook,
    skill: values.skill,
    check: values.check,
    files: values.file,
  };

  switch (command) {
    case "check":
      return check(flags);
    case "report":
      return report(flags);
    case "hook":
      return hook(flags);
    case "mcp":
      // The process now lives for as long as the client keeps stdin open.
      await serveStdio({ cwd: flags.cwd, entry: flags.entry, app: flags.app });
      return 0;
    case "init":
      return init(flags);
    case "notes":
      return notes(flags);
    case "guidelines":
      return guidelines(flags);
    case "doctor": {
      const result = await runDoctor({ cwd: flags.cwd, entry: flags.entry });
      console.log(result.text);
      return result.exitCode;
    }
    case "map":
      return map(flags);
    default:
      console.error(`Unknown command "${command}".\n\n${HELP}`);
      return 1;
  }
}

main(process.argv.slice(2)).then(
  (code) => {
    process.exitCode = code;
  },
  (error: unknown) => {
    if (error instanceof ProjectDetectionError) {
      console.error(`${error.message}\n${error.hint}`);
    } else if (error instanceof ConfigError || error instanceof AnalysisError) {
      console.error(error.message);
    } else {
      console.error(error instanceof Error ? error.message : String(error));
    }
    process.exitCode = 1;
  },
);
