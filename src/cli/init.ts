import * as fs from "node:fs";
import { createRequire } from "node:module";
import * as path from "node:path";
import { detectProject } from "../project/detect";

export interface InitOptions {
  cwd: string;
  /** Show what would be written without touching the file. */
  print: boolean;
}

export interface InitResult {
  file: string;
  status: "created" | "updated" | "unchanged" | "printed";
  entry: { command: string; args: string[] };
  /** Set when the entry points at a machine-specific path. */
  warning: string | null;
}

const SERVER_NAME = "nest-atlas";

/**
 * How the MCP client should start the server. `node` plus a path inside the project's own
 * node_modules works the same on every OS and uses the version the project pinned.
 */
function serverEntry(root: string): { entry: InitResult["entry"]; warning: string | null } {
  try {
    createRequire(path.join(root, "package.json")).resolve("nest-atlas/package.json");
    return {
      entry: { command: "node", args: ["./node_modules/nest-atlas/dist/cli/index.js", "mcp"] },
      warning: null,
    };
  } catch {
    const cli = path.join(__dirname, "index.js").split(path.sep).join("/");
    return {
      entry: { command: "node", args: [cli, "mcp"] },
      warning:
        "nest-atlas is not installed in this project, so the entry points at this machine's copy. " +
        "Install it as a dev dependency and run init again before committing .mcp.json.",
    };
  }
}

/** Adds the nest-atlas server to the project's .mcp.json, keeping every other server as it is. */
export function initProject(options: InitOptions): InitResult {
  const project = detectProject({ cwd: options.cwd });
  const file = path.join(project.root, ".mcp.json");
  const { entry, warning } = serverEntry(project.root);

  let config: { mcpServers?: Record<string, unknown> } & Record<string, unknown> = {};
  const exists = fs.existsSync(file);
  if (exists) {
    try {
      config = JSON.parse(fs.readFileSync(file, "utf8")) as typeof config;
    } catch {
      throw new Error(`${file} is not valid JSON. Fix or remove it, then run init again; it was not changed.`);
    }
  }

  const servers = { ...(config.mcpServers ?? {}) };
  const unchanged = JSON.stringify(servers[SERVER_NAME]) === JSON.stringify(entry);
  servers[SERVER_NAME] = entry;
  const next = { ...config, mcpServers: servers };

  if (options.print) return { file, status: "printed", entry, warning };
  if (unchanged) return { file, status: "unchanged", entry, warning };
  fs.writeFileSync(file, `${JSON.stringify(next, null, 2)}\n`);
  return { file, status: exists ? "updated" : "created", entry, warning };
}
