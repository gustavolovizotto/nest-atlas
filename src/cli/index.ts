#!/usr/bin/env node
import { parseArgs } from "node:util";
import { buildAppMap } from "../map/build-map";
import { ProjectDetectionError } from "../project/detect";
import { toolVersion } from "../util/version";
import { renderFailure, renderSummary } from "./render";

const HELP = `nest-atlas ${toolVersion()}
Lets AI coding agents ask your NestJS app what it is made of, instead of guessing.

Usage:
  nest-atlas map [options]     Map the app in the current directory

Options:
  --json             Print the full map as JSON instead of a summary
  --no-cache         Ignore the stored map and load the app again
  --entry <file>     File that exports the root module, optionally with #ExportName
                     (default: <sourceRoot>/app.module.ts#AppModule)
  --cwd <dir>        Project directory (default: current directory)
  --timeout <ms>     Give up loading the app after this long (default: 60000)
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
    cwd: values.cwd ?? process.cwd(),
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
      console.error(error instanceof Error ? (error.stack ?? error.message) : String(error));
    }
    process.exitCode = 1;
  },
);
