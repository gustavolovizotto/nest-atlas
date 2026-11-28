#!/usr/bin/env node
import { parseArgs } from "node:util";
import { buildAppMap } from "../map/build-map";
import { serveStdio } from "../mcp/server";
import { ProjectDetectionError } from "../project/detect";
import { toolVersion } from "../util/version";
import { runGuidelines } from "../guidelines/apply";
import { checkNotes, loadNotes } from "../notes/store";
import { runDoctor } from "./doctor";
import { initProject } from "./init";
import { renderFailure, renderSummary } from "./render";

const HELP = `nest-atlas ${toolVersion()}
Lets AI coding agents ask your NestJS app what it is made of, instead of guessing.

Usage:
  nest-atlas init [--print]    Register the MCP server in this project's .mcp.json
  nest-atlas mcp               Start the MCP server on stdio (what your AI agent runs)
  nest-atlas map [options]     Print a map of the app in the current directory
  nest-atlas doctor            Check that this project can be mapped, and what to fix if not
  nest-atlas guidelines        Write how this app is wired into AGENTS.md / CLAUDE.md, for AI agents
  nest-atlas notes [--check]   List the team notes in .atlas/notes/ and flag orphaned ones

Options:
  --cwd <dir>        Project directory (default: current directory)
  --entry <file>     File that exports the root module, optionally with #ExportName
                     (default: <sourceRoot>/app.module.ts#AppModule)
  --json             map: print the full map as JSON instead of a summary
  --no-cache         map: ignore the stored map and load the app again
  --timeout <ms>     map: give up loading the app after this long (default: 60000)
  --print            init, guidelines: show what would be written without writing it
  --check            guidelines: exit 1 if the block in the files is missing or out of date
                     notes: exit 1 if a note points at something that no longer exists
  --file <name>      guidelines: file to write to; repeat for several
                     (default: AGENTS.md and CLAUDE.md if present, else AGENTS.md)
  -h, --help         Show this help
  -v, --version      Show the version

The app is loaded in NestJS preview mode: providers and controllers are not
instantiated, nothing listens on a port, and no database connection is opened.`;

async function main(argv: string[]): Promise<number> {
  const { values, positionals } = parseArgs({
    args: argv,
    allowPositionals: true,
    options: {
      json: { type: "boolean", default: false },
      "no-cache": { type: "boolean", default: false },
      print: { type: "boolean", default: false },
      check: { type: "boolean", default: false },
      file: { type: "string", multiple: true },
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
  const cwd = values.cwd ?? process.cwd();

  if (command === "mcp") {
    // The process now lives for as long as the client keeps stdin open.
    await serveStdio({ cwd, entry: values.entry });
    return 0;
  }

  if (command === "init") {
    const result = initProject({ cwd, print: values.print });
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

  if (command === "notes") {
    const result = await buildAppMap({ cwd, entry: values.entry });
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
    return values.check && orphans.length > 0 ? 1 : 0;
  }

  if (command === "guidelines") {
    const result = await runGuidelines({
      cwd,
      entry: values.entry,
      files: values.file,
      check: values.check,
      print: values.print,
    });
    if (!result.ok) {
      console.error(renderFailure(result.failure));
      return 1;
    }
    if (values.print) {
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

  if (command === "doctor") {
    const result = await runDoctor({ cwd, entry: values.entry });
    console.log(result.text);
    return result.exitCode;
  }

  if (command !== "map") {
    console.error(`Unknown command "${command}".\n\n${HELP}`);
    return 1;
  }

  const timeoutMs = values.timeout ? Number(values.timeout) : undefined;
  if (timeoutMs !== undefined && !(timeoutMs > 0)) {
    console.error(`--timeout expects a positive number of milliseconds, got "${values.timeout}".`);
    return 1;
  }

  const result = await buildAppMap({
    cwd,
    entry: values.entry,
    useCache: !values["no-cache"],
    timeoutMs,
  });
  if (!result.ok) {
    console.error(renderFailure(result.failure));
    return 1;
  }
  console.log(values.json ? JSON.stringify(result.map, null, 2) : renderSummary(result.map, result.fromCache));
  return 0;
}

main(process.argv.slice(2)).then(
  (code) => {
    process.exitCode = code;
  },
  (error: unknown) => {
    if (error instanceof ProjectDetectionError) {
      console.error(`${error.message}\n${error.hint}`);
    } else {
      console.error(error instanceof Error ? error.message : String(error));
    }
    process.exitCode = 1;
  },
);
