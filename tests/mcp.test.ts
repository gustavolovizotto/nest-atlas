import * as fs from "node:fs";
import * as path from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { CLI, fixture, FIXTURES } from "./helpers";

/** Talks to the real server over stdio, the way an AI agent does. */
async function connect(cwd: string): Promise<Client> {
  const client = new Client({ name: "nest-atlas-tests", version: "0.0.0" });
  await client.connect(
    new StdioClientTransport({
      command: process.execPath,
      args: [CLI, "mcp", "--cwd", cwd],
      stderr: "pipe",
    }),
  );
  return client;
}

async function call(client: Client, name: string, args: Record<string, unknown> = {}) {
  const result = await client.callTool({ name, arguments: args });
  const content = result.content as { type: string; text: string }[];
  return { text: content.map((part) => part.text).join("\n"), isError: result.isError === true };
}

describe("MCP server on the basic app", () => {
  let client: Client;
  beforeAll(async () => {
    client = await connect(fixture("basic"));
  });
  afterAll(() => client.close());

  it("introduces itself and tells the agent how to use it", () => {
    expect(client.getServerVersion()?.name).toBe("nest-atlas");
    expect(client.getInstructions()).toContain("app_overview first");
  });

  it("offers the five tools, all marked read-only, each with a description", async () => {
    const { tools } = await client.listTools();
    expect(tools.map((tool) => tool.name).sort()).toEqual([
      "app_overview",
      "describe_module",
      "find_provider",
      "list_modules",
      "list_routes",
    ]);
    for (const tool of tools) {
      expect(tool.annotations?.readOnlyHint).toBe(true);
      expect(tool.description?.length).toBeGreaterThan(60);
    }
  });

  it("app_overview: shape of the app, global modules and app-wide guard", async () => {
    const { text, isError } = await call(client, "app_overview");
    expect(isError).toBe(false);
    expect(text).toContain("fixture-basic: NestJS 11.");
    expect(text).toContain("4 app modules, 8 app providers, 2 controllers, 5 routes.");
    expect(text).toContain("- OrdersModule (src/orders/orders.module.ts): imports UsersModule; 2 routes");
    expect(text).toContain("SharedModule (src/shared/shared.module.ts)");
    expect(text).toContain("- guard AuthGuard (src/auth/auth.guard.ts), registered in AppModule");
    expect(text).toContain("main.ts");
  });

  it("list_modules: app modules by default, libraries on request", async () => {
    const app = await call(client, "list_modules");
    expect(app.text).toContain("4 modules:");
    expect(app.text).toContain("- SharedModule (src/shared/shared.module.ts) [global]");
    expect(app.text).toContain("holds: 1 provider (1 exported), 0 controllers");
    expect(app.text).toContain("holds: 2 providers (1 exported), 1 controller");
    expect(app.text).not.toContain("InternalCoreModule");
  });

  it("describe_module: providers, routes with their enhancers, and what can be injected", async () => {
    const { text } = await call(client, "describe_module", { name: "orders" });
    expect(text).toContain("OrdersModule (src/orders/orders.module.ts)");
    expect(text).toContain("Imported by: AppModule");
    expect(text).toContain("- OrdersService (src/orders/orders.service.ts): internal to this module");
    expect(text).toContain("- RequestContext (src/orders/request-context.ts): internal to this module, request-scoped");
    expect(text).toContain("DELETE /orders/:id -> remove  [guard RolesGuard]");
    expect(text).toContain("- from UsersModule (src/users/users.module.ts): UsersService");
    expect(text).not.toContain("UsersRepository");
    expect(text).toContain("- from global modules, no import needed: SharedModule");
  });

  it("describe_module: suggests names when the module does not exist", async () => {
    const { text, isError } = await call(client, "describe_module", { name: "user" });
    expect(isError).toBe(false);
    expect(text).toBe('No module named "user". Did you mean: UsersModule?');
  });

  it("list_routes: grouped by controller, with filters", async () => {
    const all = await call(client, "list_routes");
    expect(all.text).toContain("5 routes:");
    expect(all.text).toContain("UsersController [UsersModule] (src/users/users.controller.ts)");
    expect(all.text).toContain("  GET /users/:id -> findOne");
    expect(all.text).toContain("Applied to every route by the app: guard AuthGuard.");

    const guarded = await call(client, "list_routes", { guarded: true });
    expect(guarded.text).toContain("1 route:");
    expect(guarded.text).toContain("DELETE /orders/:id -> remove  [guard RolesGuard]");

    const posts = await call(client, "list_routes", { module: "UsersModule", method: "post" });
    expect(posts.text).toContain("1 route:");
    expect(posts.text).toContain("POST /users -> create");

    const paged = await call(client, "list_routes", { limit: 2 });
    expect(paged.text).toContain("5 routes, showing 1-2:");
    expect(paged.text).toContain("call again with offset 2");
  });

  it("find_provider: says whether it is exported and what to import", async () => {
    const exported = await call(client, "find_provider", { query: "UsersService" });
    expect(exported.text).toContain("UsersService: provider in UsersModule (src/users/users.service.ts)");
    expect(exported.text).toContain("use: exported: add UsersModule to your module's imports to inject it");
    expect(exported.text).toContain("depends on: UsersRepository");
    expect(exported.text).toContain("used by: OrdersService (OrdersModule), UsersController");

    const guard = await call(client, "find_provider", { query: "RolesGuard" });
    expect(guard.text).toContain('1 match for "RolesGuard"');

    const internal = await call(client, "find_provider", { query: "repository" });
    expect(internal.text).toContain("not exported: injectable only inside UsersModule");

    const global = await call(client, "find_provider", { query: "clock" });
    expect(global.text).toContain("exported by global module SharedModule: injectable anywhere");

    const missing = await call(client, "find_provider", { query: "MailService" });
    expect(missing.text).toContain('No provider matches "MailService"');
  });

  it("rejects arguments that do not fit the tool", async () => {
    const result = await client
      .callTool({ name: "list_routes", arguments: { limit: 0 } })
      .then((value) => ({ rejected: false, isError: value.isError === true }))
      .catch(() => ({ rejected: true, isError: true }));
    expect(result.isError).toBe(true);
  });
});

describe("MCP server follows the code", () => {
  const COPY = path.join(FIXTURES, ".tmp-mcp-test");
  let client: Client;
  beforeAll(async () => {
    fs.rmSync(COPY, { recursive: true, force: true });
    fs.cpSync(fixture("basic"), COPY, {
      recursive: true,
      filter: (source) => !["dist", ".nest-atlas"].includes(path.basename(source)),
    });
    client = await connect(COPY);
  });
  afterAll(async () => {
    await client.close();
    fs.rmSync(COPY, { recursive: true, force: true });
  });

  it("answers from the edited source on the next call, without a restart", async () => {
    expect((await call(client, "list_routes")).text).toContain("5 routes:");

    const controller = path.join(COPY, "src", "users", "users.controller.ts");
    fs.writeFileSync(
      controller,
      fs.readFileSync(controller, "utf8").replace("@Post()", '@Get("search")\n  search(): string[] {\n    return [];\n  }\n\n  @Post()'),
    );

    const after = await call(client, "list_routes");
    expect(after.text).toContain("6 routes:");
    expect(after.text).toContain("GET /users/search -> search");
  });
});

describe("MCP server when the app cannot be loaded", () => {
  it("returns the app's own error as a tool error instead of crashing", async () => {
    // Another test maps this fixture successfully with the env set; without clearing its stored
    // map the server would, correctly, answer from it.
    fs.rmSync(path.join(fixture("broken-import"), ".nest-atlas"), { recursive: true, force: true });
    const client = await connect(fixture("broken-import"));
    try {
      const { text, isError } = await call(client, "app_overview");
      expect(isError).toBe(true);
      expect(text).toContain("REQUIRED_SECRET is required");
      expect(text).toContain("check your .env");
      // Still alive and answering.
      expect((await client.listTools()).tools).toHaveLength(5);
    } finally {
      await client.close();
    }
  });
});
