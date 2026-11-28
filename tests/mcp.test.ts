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

const TOOL_NAMES = [
  "add_note",
  "app_overview",
  "config_keys",
  "describe_entity",
  "describe_module",
  "describe_route",
  "diagnose",
  "find_provider",
  "how_to_use",
  "list_entities",
  "list_handlers",
  "list_modules",
  "list_notes",
  "list_routes",
  "who_injects",
];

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

  it("offers fifteen tools, each with a description, read-only except add_note", async () => {
    const { tools } = await client.listTools();
    expect(tools.map((tool) => tool.name).sort()).toEqual(TOOL_NAMES);
    for (const tool of tools) {
      expect(tool.annotations?.readOnlyHint).toBe(tool.name !== "add_note");
      expect(tool.description?.length).toBeGreaterThan(60);
    }
  });

  it("app_overview: shape of the app, global modules, app-wide guard and main.ts", async () => {
    const { text, isError } = await call(client, "app_overview");
    expect(isError).toBe(false);
    expect(text).toContain("fixture-basic: NestJS 11.");
    expect(text).toContain("4 app modules, 8 app providers, 2 controllers, 5 routes.");
    expect(text).toMatch(/- OrdersModule \(src\/orders\/orders\.module\.ts:\d+\): imports UsersModule; 2 routes/);
    // The global module is a declared import of AppModule and is reported as such.
    expect(text).toMatch(/- AppModule \(src\/app\.module\.ts:\d+\): imports .*SharedModule/);
    expect(text).toMatch(/- guard AuthGuard \(src\/auth\/auth\.guard\.ts:\d+\), registered in AppModule/);
    expect(text).toContain("Also mapped: 2 config keys (config_keys).");
    expect(text).toContain('Set in src/main.ts: global prefix "api" (prepend it to every route path); global pipes: new ValidationPipe({ whitelist: true }); CORS enabled.');
  });

  it("list_modules: app modules by default, without Nest's own", async () => {
    const app = await call(client, "list_modules");
    expect(app.text).toContain("4 modules:");
    expect(app.text).toMatch(/- SharedModule \(src\/shared\/shared\.module\.ts:\d+\) \[global\]/);
    expect(app.text).toContain("holds: 1 provider (1 exported), 0 controllers");
    expect(app.text).toContain("holds: 2 providers (1 exported), 1 controller");
    expect(app.text).not.toContain("InternalCoreModule");
  });

  it("describe_module: providers, routes with their enhancers, and what can be injected", async () => {
    const { text } = await call(client, "describe_module", { name: "orders" });
    expect(text).toMatch(/^OrdersModule \(src\/orders\/orders\.module\.ts:\d+\)/);
    expect(text).toContain("Imported by: AppModule");
    expect(text).toMatch(/- OrdersService \(src\/orders\/orders\.service\.ts:\d+\): internal to this module/);
    expect(text).toMatch(/- RequestContext \(src\/orders\/request-context\.ts:\d+\): internal to this module, request-scoped/);
    expect(text).toContain("DELETE /orders/:id -> remove  [guard RolesGuard]");
    expect(text).toMatch(/- from UsersModule \(src\/users\/users\.module\.ts:\d+\): UsersService/);
    expect(text).not.toContain("UsersRepository");
    expect(text).toContain("- from global modules, no import needed: SharedModule");
  });

  it("describe_module: suggests names when the module does not exist", async () => {
    const { text, isError } = await call(client, "describe_module", { name: "user" });
    expect(isError).toBe(false);
    expect(text).toBe('No module named "user". Did you mean: UsersModule?');
  });

  it("list_routes: grouped by controller, with the app's own decorators and filters", async () => {
    const all = await call(client, "list_routes");
    expect(all.text).toContain("5 routes:");
    expect(all.text).toMatch(/UsersController \[UsersModule\] \(src\/users\/users\.controller\.ts:\d+\)/);
    expect(all.text).toContain("  GET /users -> list  [@Public]");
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

  it("describe_route: handler, enhancers, parameters and the fields of its DTOs", async () => {
    const { text } = await call(client, "describe_route", { path: "/users", method: "POST" });
    expect(text).toMatch(/Handled by UsersController\.create in UsersModule \(src\/users\/users\.controller\.ts:\d+\)/);
    expect(text).toContain("Runs through: guard AuthGuard (app-wide)");
    expect(text).toContain("  body dto: CreateUserDto");
    expect(text).toContain("Returns: UserResponseDto");
    expect(text).toMatch(/Input:\n  CreateUserDto \(src\/users\/dto\/create-user\.dto\.ts:\d+\)/);
    expect(text).toContain("    name: string  @IsString @MaxLength(120)");
    expect(text).toContain("    nickname?: string  @IsOptional @IsString");
    expect(text).toMatch(/Response:\n  UserResponseDto/);

    const open = await call(client, "describe_route", { path: "/users", method: "GET" });
    expect(open.text).toContain("Decorators on the handler: @Public");
    expect(open.text).toContain("Parameters:\n  none");

    const guarded = await call(client, "describe_route", { path: "/orders/:id" });
    expect(guarded.text).toContain("Runs through: guard AuthGuard (app-wide), guard RolesGuard");
    expect(guarded.text).toContain('  param("id") id: string');

    const missing = await call(client, "describe_route", { path: "/nothing" });
    expect(missing.text).toContain('No route matches "/nothing"');
  });

  it("find_provider: says whether it is exported and what to import", async () => {
    const exported = await call(client, "find_provider", { query: "UsersService" });
    expect(exported.text).toMatch(/UsersService: provider in UsersModule \(src\/users\/users\.service\.ts:\d+\)/);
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

  it("who_injects: follows the chain in both directions", async () => {
    const { text } = await call(client, "who_injects", { name: "UsersService" });
    expect(text).toContain("Depends on it (2 levels):\n- OrdersService (OrdersModule)\n  - OrdersController (OrdersModule)\n- UsersController (UsersModule)");
    expect(text).toContain("It depends on (2 levels):\n- UsersRepository (UsersModule)");

    const shallow = await call(client, "who_injects", { name: "UsersService", depth: 1 });
    expect(shallow.text).not.toContain("OrdersController");
  });

  it("how_to_use: yes with the reason, or no with the exact steps", async () => {
    const ask = async (provider: string, module: string) => (await call(client, "how_to_use", { provider, module })).text;

    expect(await ask("UsersService", "OrdersModule")).toContain("Yes: OrdersModule imports UsersModule, which exports it.");
    expect(await ask("ClockService", "UsersModule")).toContain("Yes: SharedModule is global, so nothing needs importing.");
    expect(await ask("UsersRepository", "UsersModule")).toContain("Yes: it belongs to UsersModule itself.");

    const notExported = await ask("UsersRepository", "OrdersModule");
    expect(notExported).toContain("No: OrdersModule cannot inject it yet.");
    expect(notExported).toContain("1. Add UsersRepository to the exports of UsersModule.");
    // OrdersModule already imports UsersModule: no second step.
    expect(notExported).not.toContain("2.");

    const circular = await ask("OrdersService", "UsersModule");
    expect(circular).toContain("1. Add OrdersService to the exports of OrdersModule.");
    expect(circular).toContain("2. Add OrdersModule to the imports of UsersModule.");
    expect(circular).toContain("3. Careful: OrdersModule already imports UsersModule");

    expect(await ask("AuthGuard", "UsersModule")).toContain("registered app-wide as guard");
    expect(await ask("Nope", "UsersModule")).toContain('No provider named "Nope"');
  });

  it("config_keys: names and where they are read, never values", async () => {
    const { text } = await call(client, "config_keys");
    expect(text).toContain("2 keys read by the app (names only):");
    expect(text).toMatch(/- ORDERS_MAX_ITEMS: src\/orders\/orders\.module\.ts:\d+/);
    expect(text).toMatch(/- PORT: src\/main\.ts:\d+/);
  });

  it("list_entities and list_handlers: say plainly when there is nothing", async () => {
    expect((await call(client, "list_entities")).text).toContain("No @Entity classes found");
    expect((await call(client, "list_handlers")).text).toContain("No event listeners");
  });

  it("rejects arguments that do not fit the tool", async () => {
    const result = await client
      .callTool({ name: "list_routes", arguments: { limit: 0 } })
      .then((value) => ({ isError: value.isError === true }))
      .catch(() => ({ isError: true }));
    expect(result.isError).toBe(true);
  });
});

describe("MCP server on the advanced app", () => {
  it("list_handlers: the event listener with its module and location", async () => {
    const client = await connect(fixture("advanced"));
    try {
      const { text } = await call(client, "list_handlers", { kind: "event" });
      expect(text).toContain('- event "cat.created" -> OwnersListener.handleCatCreated [OwnersModule] (src/owners/owners.listener.ts:7)');
      const circular = await call(client, "who_injects", { name: "CatsService", depth: 3 });
      expect(circular.text).toContain("[circular]");
    } finally {
      await client.close();
    }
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
  it("answers from the source and says the app was not loaded", async () => {
    // Another test maps this fixture successfully with the env set; without clearing its stored
    // map the server would, correctly, answer from it.
    fs.rmSync(path.join(fixture("broken-import"), ".nest-atlas"), { recursive: true, force: true });
    const client = await connect(fixture("broken-import"));
    try {
      const { text, isError } = await call(client, "app_overview");
      expect(isError).toBe(false);
      expect(text).toContain("1 app module, 1 app provider, 1 controller, 1 route.");
      expect(text).toContain("Note: the app could not be loaded (REQUIRED_SECRET is required), so this was read from the source alone.");
      const routes = await call(client, "list_routes");
      expect(routes.text).toContain("GET /health -> check");
    } finally {
      await client.close();
    }
  });
});
