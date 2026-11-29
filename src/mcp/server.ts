import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { renderFailure } from "../cli/render";
import { buildAppMap } from "../map/build-map";
import { loadNotes } from "../notes/store";
import { ProjectDetectionError } from "../project/detect";
import { TOOLS, type Tool } from "../tools";
import { toolVersion } from "../util/version";

export interface ServerOptions {
  /** Directory of the NestJS project to answer about. */
  cwd: string;
  entry?: string;
  /** App, or app/profile, to answer about by default. */
  app?: string;
}

const INSTRUCTIONS =
  "nest-atlas answers questions about this NestJS app from the module graph Nest itself builds, " +
  "so the answers reflect how the app is really wired, not a guess from reading files. " +
  "Call app_overview first in a new task. Before creating a provider, call find_provider to check it " +
  "does not exist. Before adding a constructor dependency, call how_to_use to learn whether the module " +
  "can inject it and what to change if not. Before changing a module or an endpoint, call " +
  "describe_module or describe_route. Before changing a provider others rely on, call who_injects. " +
  "Answers always reflect the current source. When you learn something about a module, route, provider " +
  "or entity that the code does not show (a decision, a trap, a constraint), record it with add_note: it " +
  "comes back in later answers about that thing, for everyone on the team. Every tool is read-only " +
  "except add_note, which writes one file in .atlas/notes/.";

type ToolResult = { content: { type: "text"; text: string }[]; isError?: boolean };

const text = (value: string, isError = false): ToolResult => ({
  content: [{ type: "text", text: value }],
  ...(isError ? { isError: true } : {}),
});

/**
 * Runs one tool against a fresh map. The map is rebuilt only when a source file changed
 * (see cache.ts), so every answer matches the code as it is right now.
 */
async function answer(tool: Tool, args: unknown, options: ServerOptions): Promise<ToolResult> {
  try {
    const result = await buildAppMap({ cwd: options.cwd, entry: options.entry, app: options.app });
    if (!result.ok) return text(renderFailure(result.failure), true);
    const root = result.project.root;
    return text(tool.run(result.map, args, { root, notes: loadNotes(root) }));
  } catch (error) {
    if (error instanceof ProjectDetectionError) return text(`${error.message}\n${error.hint}`, true);
    return text(`nest-atlas failed: ${error instanceof Error ? error.message : String(error)}`, true);
  }
}

export function createServer(options: ServerOptions): McpServer {
  const server = new McpServer(
    { name: "nest-atlas", version: toolVersion() },
    { instructions: INSTRUCTIONS },
  );
  for (const tool of TOOLS) {
    server.registerTool(
      tool.name,
      {
        title: tool.title,
        description: tool.description,
        inputSchema: tool.input,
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
