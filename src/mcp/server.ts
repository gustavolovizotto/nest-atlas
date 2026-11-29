import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";
import { renderFailure } from "../cli/render";
import { ConfigError, listTargets, loadConfig, targetLabel } from "../config/config";
import { buildAppMap } from "../map/build-map";
import { loadNotes } from "../notes/store";
import { findProjectRoot, ProjectDetectionError } from "../project/detect";
import type { Tool } from "../tools";
import { TOOLS, type ProjectTool } from "../tools/surface";
import { toolVersion } from "../util/version";

export interface ServerOptions {
  /** Directory of the NestJS project to answer about. */
  cwd: string;
  entry?: string;
  /** App, or app/profile, to answer about when a call does not name one. */
  app?: string;
}

const INSTRUCTIONS =
  "nest-atlas answers questions about this NestJS app from the module graph Nest itself builds, and " +
  "verifies its architecture. In a new task call overview first. Before creating a class, call find to " +
  "check it does not exist. Before adding a constructor dependency, call can_inject. Before changing a " +
  "module, route or provider, call describe; before changing something others rely on, call impact. " +
  "After changing modules, providers, constructors or imports, call check and fix what it reports: it " +
  "loads every app and profile in a second or two, without a database, and catches the dependency errors " +
  "the app would hit on its next start. When you learn something about a module, route, provider or " +
  "entity that the code does not show, record it with add_note. Every tool is read-only except add_note, " +
  "which writes one file in .atlas/notes/.";

type ToolResult = { content: { type: "text"; text: string }[]; isError?: boolean };

const text = (value: string, isError = false): ToolResult => ({
  content: [{ type: "text", text: value }],
  ...(isError ? { isError: true } : {}),
});

const isProjectTool = (tool: Tool): tool is ProjectTool => "execute" in tool;

/**
 * Runs one tool against a fresh map. The map is rebuilt only when a source file changed
 * (see cache.ts), so every answer matches the code as it is right now.
 */
async function answer(tool: Tool, args: unknown, options: ServerOptions): Promise<ToolResult> {
  try {
    if (isProjectTool(tool)) return text(await tool.execute(args, findProjectRoot(options.cwd)));

    const { app, ...rest } = (args ?? {}) as { app?: string } & Record<string, unknown>;
    const result = await buildAppMap({ cwd: options.cwd, entry: options.entry, app: app ?? options.app });
    if (!result.ok) return text(renderFailure(result.failure), true);
    const root = result.project.root;
    return text(
      tool.run(result.map, rest, {
        root,
        notes: loadNotes(root),
        config: result.config,
        targets: listTargets(result.config).map(({ target }) => targetLabel(target)),
      }),
    );
  } catch (error) {
    if (error instanceof ProjectDetectionError) return text(`${error.message}\n${error.hint}`, true);
    if (error instanceof ConfigError) return text(error.message, true);
    return text(`nest-atlas failed: ${error instanceof Error ? error.message : String(error)}`, true);
  }
}

/** Apps and profiles the project declares, as the `app` argument accepts them. Empty for a single-app project. */
function declaredApps(cwd: string): string[] {
  try {
    const targets = listTargets(loadConfig(findProjectRoot(cwd)).config);
    return targets.length > 1 ? targets.map(({ target }) => `${target.app}/${target.profile}`) : [];
  } catch {
    return [];
  }
}

export function createServer(options: ServerOptions): McpServer {
  const server = new McpServer({ name: "nest-atlas", version: toolVersion() }, { instructions: INSTRUCTIONS });
  const apps = declaredApps(options.cwd);
  for (const tool of TOOLS) {
    // A project with one app pays nothing for the multi-app case: the argument is not even declared.
    const input =
      apps.length > 0 && !isProjectTool(tool)
        ? {
            ...tool.input,
            app: z.string().optional().describe(`Which app to ask about: ${apps.join(", ")}. Default: ${options.app ?? apps[0]}.`),
          }
        : tool.input;
    server.registerTool(
      tool.name,
      {
        title: tool.title,
        description: tool.description,
        inputSchema: input,
        annotations: { readOnlyHint: !tool.writes, destructiveHint: false, openWorldHint: false },
      },
      (args: unknown) => answer(tool, args, options),
    );
  }
  return server;
}

/** Serves MCP over stdio. stdout belongs to the protocol: nothing else may write to it. */
export async function serveStdio(options: ServerOptions): Promise<void> {
  await createServer(options).connect(new StdioServerTransport());
}
