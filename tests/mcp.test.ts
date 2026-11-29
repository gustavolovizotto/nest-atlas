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
    new StdioClientTransport({ command: process.execPath, args: [CLI, "mcp", "--cwd", cwd], stderr: "pipe" }),
  );
  return client;
}

async function call(client: Client, name: string, args: Record<string, unknown> = {}) {
  const result = await client.callTool({ name, arguments: args });
  const content = result.content as { type: string; text: string }[];
  return { text: content.map((part) => part.text).join("\n"), isError: result.isError === true };
}

const TOOL_NAMES = ["add_note", "can_inject", "check", "describe", "find", "impact", "list", "list_notes", "overview"];

describe("MCP server on the basic app", () => {
  let client: Client;
  beforeAll(async () => {
    client = await connect(fixture("basic"));
  });
  afterAll(() => client.close());

  it("introduces itself and tells the agent when to use each tool", () => {
    expect(client.getServerVersion()?.name).toBe("nest-atlas");
    expect(client.getInstructions()).toContain("call overview first");
    expect(client.getInstructions()).toContain("call check and fix what it reports");
  });

  it("offers nine tools, each with a description, read-only except add_note", async () => {
    const { tools } = await client.listTools();
    expect(tools.map((tool) => tool.name).sort()).toEqual(TOOL_NAMES);
    for (const tool of tools) {
      expect(tool.annotations?.readOnlyHint).toBe(tool.name !== "add_note");
      expect(tool.description?.length).toBeGreaterThan(60);
    }
    // A project with a single app is not asked which app it means.
    expect(JSON.stringify(tools.find((tool) => tool.name === "overview")?.inputSchema)).not.toContain('"app"');
    // The definitions are sent with every request: their size is a cost the user pays.
    expect(JSON.stringify(tools).length).toBeLessThan(9000);
  });

  it("overview: shape of the app, global modules, app-wide guard and main.ts", async () => {
    const { text, isError } = await call(client, "overview");
    expect(isError).toBe(false);
    expect(text).toContain("fixture-basic: NestJS 11.");
    expect(text).toContain("4 app modules, 8 app providers, 2 controllers, 5 routes.");
    expect(text).toMatch(/- OrdersModule \(src\/orders\/orders\.module\.ts:\d+\): imports UsersModule; 2 routes/);
    expect(text).toMatch(/- AppModule \(src\/app\.module\.ts:\d+\): imports .*SharedModule/);
    expect(text).toMatch(/- guard AuthGuard \(src\/auth\/auth\.guard\.ts:\d+\), registered in AppModule/);
    expect(text).toContain("Also mapped: 2 config keys (list config).");
    expect(text).toContain('Set in src/main.ts: global prefix "api" (prepend it to every route path); global pipes: new ValidationPipe({ whitelist: true }); CORS enabled.');
  });

  it("list modules: the app's own, with what each holds, a text filter and paging", async () => {
    const all = await call(client, "list", { what: "modules" });
    expect(all.text).toContain("4 modules:");
    expect(all.text).toMatch(/- SharedModule \(src\/shared\/shared\.module\.ts:\d+\) \[global\]/);
    expect(all.text).toContain("holds: 1 provider (1 exported), 0 controllers");
    expect(all.text).not.toContain("InternalCoreModule");

    expect((await call(client, "list", { what: "modules", text: "order" })).text).toContain("1 module:");
    const paged = await call(client, "list", { what: "modules", limit: 2 });
    expect(paged.text).toContain("4 modules, showing 1-2:");
    expect(paged.text).toContain("call again with offset 2");
  });

  it("describe a module: providers, routes with their enhancers, and what can be injected", async () => {
    const { text } = await call(client, "describe", { name: "OrdersModule" });
    expect(text).toMatch(/^OrdersModule \(src\/orders\/orders\.module\.ts:\d+\)/);
    expect(text).toContain("Imported by: AppModule");
    expect(text).toMatch(/- OrdersService \(src\/orders\/orders\.service\.ts:\d+\): internal to this module/);
    expect(text).toMatch(/- RequestContext \(src\/orders\/request-context\.ts:\d+\): internal to this module, request-scoped/);
    expect(text).toContain("DELETE /orders/:id -> remove  [guard RolesGuard]");
    expect(text).toMatch(/- from UsersModule \(src\/users\/users\.module\.ts:\d+\): UsersService/);
    expect(text).not.toContain("UsersRepository");
    expect(text).toContain("- from global modules, no import needed: SharedModule");
    // The short form with the explicit prefix reaches the same module.
    expect((await call(client, "describe", { name: "module:orders" })).text).toBe(text);
  });

  it("describe a route: handler, enhancers, parameters and the fields of its DTOs", async () => {
    const { text } = await call(client, "describe", { name: "POST /users" });
    expect(text).toMatch(/Handled by UsersController\.create in UsersModule \(src\/users\/users\.controller\.ts:\d+\)/);
    expect(text).toContain("Runs through: guard AuthGuard (app-wide)");
    expect(text).toContain("  body dto: CreateUserDto");
    expect(text).toContain("Returns: UserResponseDto");
    expect(text).toContain("    nickname?: string  @IsOptional @IsString");
    expect(text).toMatch(/Response:\n  UserResponseDto/);

    expect((await call(client, "describe", { name: "GET /users" })).text).toContain("Decorators on the handler: @Public");
    const guarded = await call(client, "describe", { name: "/orders/:id" });
    expect(guarded.text).toContain("Runs through: guard AuthGuard (app-wide), guard RolesGuard");
    expect(guarded.text).toContain('  param("id") id: string');
    expect((await call(client, "describe", { name: "route:/nothing" })).text).toContain('No route matches "/nothing"');
  });

  it("describe a provider, and suggest what is close when the name is unknown", async () => {
    const service = await call(client, "describe", { name: "UsersService" });
    expect(service.text).toMatch(/UsersService: provider in UsersModule \(src\/users\/users\.service\.ts:\d+\)/);
    expect(service.text).toContain("use: exported: add UsersModule to your module's imports to inject it");
    expect((await call(client, "describe", { name: "repositor" })).text).toContain("UsersRepository");
    expect((await call(client, "describe", { name: "Nonexistent" })).text).toContain('No provider matches "Nonexistent"');
  });

  it("find: says whether a provider is exported and what to import", async () => {
    const exported = await call(client, "find", { query: "UsersService" });
    expect(exported.text).toContain("depends on: UsersRepository");
    expect(exported.text).toContain("used by: OrdersService (OrdersModule), UsersController");
    expect((await call(client, "find", { query: "RolesGuard" })).text).toContain('1 match for "RolesGuard"');
    expect((await call(client, "find", { query: "repository" })).text).toContain("not exported: injectable only inside UsersModule");
    expect((await call(client, "find", { query: "clock" })).text).toContain("exported by global module SharedModule: injectable anywhere");
    expect((await call(client, "find", { query: "MailService" })).text).toContain('No provider matches "MailService"');
  });

  it("list routes: grouped by controller, with the app's own decorators and filters", async () => {
    const all = await call(client, "list", { what: "routes" });
    expect(all.text).toContain("5 routes:");
    expect(all.text).toMatch(/UsersController \[UsersModule\] \(src\/users\/users\.controller\.ts:\d+\)/);
    expect(all.text).toContain("  GET /users -> list  [@Public]");
    expect(all.text).toContain("Applied to every route by the app: guard AuthGuard.");

    expect((await call(client, "list", { what: "routes", guarded: true })).text).toContain("DELETE /orders/:id -> remove  [guard RolesGuard]");
    expect((await call(client, "list", { what: "routes", module: "UsersModule", method: "post" })).text).toContain("1 route:");
    expect((await call(client, "list", { what: "routes", limit: 2 })).text).toContain("5 routes, showing 1-2:");
  });

  it("list config, entities and handlers", async () => {
    expect((await call(client, "list", { what: "config" })).text).toMatch(/- ORDERS_MAX_ITEMS: src\/orders\/orders\.module\.ts:\d+/);
    expect((await call(client, "list", { what: "config", text: "port" })).text).toContain("1 key read by the app");
    expect((await call(client, "list", { what: "entities" })).text).toContain("No @Entity classes found");
    expect((await call(client, "list", { what: "handlers" })).text).toContain("No event listeners");
  });

  it("impact: follows the dependency chain in both directions", async () => {
    const { text } = await call(client, "impact", { name: "UsersService" });
    expect(text).toContain("Depends on it (2 levels):\n- OrdersService (OrdersModule)\n  - OrdersController (OrdersModule)\n- UsersController (UsersModule)");
    expect((await call(client, "impact", { name: "UsersService", depth: 1 })).text).not.toContain("OrdersController");
  });

  it("can_inject: yes with the reason, or no with the exact steps", async () => {
    const ask = async (provider: string, module: string) => (await call(client, "can_inject", { provider, module })).text;
    expect(await ask("UsersService", "OrdersModule")).toContain("Yes: OrdersModule imports UsersModule, which exports it.");
    expect(await ask("ClockService", "UsersModule")).toContain("Yes: SharedModule is global, so nothing needs importing.");
    const notExported = await ask("UsersRepository", "OrdersModule");
    expect(notExported).toContain("1. Add UsersRepository to the exports of UsersModule.");
    expect(notExported).not.toContain("2.");
    expect(await ask("OrdersService", "UsersModule")).toContain("3. Careful: OrdersModule already imports UsersModule");
    expect(await ask("AuthGuard", "UsersModule")).toContain("registered app-wide as guard");
  });

  it("check: confirms a healthy app in one line", async () => {
    const { text, isError } = await call(client, "check");
    expect(isError).toBe(false);
    expect(text).toMatch(/^app  ok      4 modules, 5 routes, \d+\.\d s\n\nEvery app starts and no rule is broken\.$/);
  });

  it("rejects arguments that do not fit the tool", async () => {
    const result = await client
      .callTool({ name: "list", arguments: { what: "routes", limit: 0 } })
      .then((value) => ({ isError: value.isError === true }))
      .catch(() => ({ isError: true }));
    expect(result.isError).toBe(true);
  });
});

describe("MCP server on a project with several apps and profiles", () => {
  let client: Client;
  beforeAll(async () => {
    client = await connect(fixture("multi"));
  });
  afterAll(() => client.close());

  it("lets every tool be asked about one app, and names the choices", async () => {
    const { tools } = await client.listTools();
    const schema = JSON.stringify(tools.find((tool) => tool.name === "overview")?.inputSchema);
    expect(schema).toContain("api/default, worker/default, worker/priority, worker/batch");
  });

  it("answers about the first app by default and about another when asked", async () => {
    const api = await call(client, "overview");
    expect(api.text).toContain("AppModule");
    expect(api.text).toContain("This project runs as 4 apps or profiles: api, worker, worker / priority, worker / batch. This answer is about api;");
    const worker = await call(client, "overview", { app: "worker" });
    expect(worker.text).toContain("WorkerModule");
    expect(worker.text).toContain("This answer is about worker;");
    expect((await call(client, "list", { what: "handlers", app: "worker" })).text).toContain('- queue "reports" -> ReportConsumer.process [WorkerModule]');
    expect((await call(client, "overview", { app: "nope" })).text).toContain('No app or profile "nope"');
  });

  it("check: reports the profile that cannot start, with the cause, and the broken rules", async () => {
    const { text } = await call(client, "check");
    expect(text).toContain("worker / batch     FAILED");
    expect(text).toContain("ExportService is provided by ReportsModule");
    expect(text).toContain("error  handlers-registered");
    expect(text).toContain("The check fails. Fix the items above and run it again.");
    expect((await call(client, "check", { app: "api" })).text).not.toContain("FAILED");
  });
});

describe("MCP server on the advanced app", () => {
  it("lists the event listener, marks circular chains and fails the check on them", async () => {
    const client = await connect(fixture("advanced"));
    try {
      const handlers = await call(client, "list", { what: "handlers", text: "cat." });
      expect(handlers.text).toContain('- event "cat.created" -> OwnersListener.handleCatCreated [OwnersModule] (src/owners/owners.listener.ts:7)');
      expect((await call(client, "impact", { name: "CatsService", depth: 3 })).text).toContain("[circular]");
      const check = await call(client, "check");
      expect(check.text).toContain("error  no-circular-modules");
      expect(check.text).toContain("error  no-circular-injection");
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

  it("answers from the edited source on the next call, and check catches a broken injection", async () => {
    expect((await call(client, "list", { what: "routes" })).text).toContain("5 routes:");

    const controller = path.join(COPY, "src", "users", "users.controller.ts");
    fs.writeFileSync(
      controller,
      fs.readFileSync(controller, "utf8").replace("@Post()", '@Get("search")\n  search(): string[] {\n    return [];\n  }\n\n  @Post()'),
    );
    expect((await call(client, "list", { what: "routes" })).text).toContain("GET /users/search -> search");

    // What an agent typically does wrong: inject a service without importing its module.
    const service = path.join(COPY, "src", "users", "users.service.ts");
    fs.writeFileSync(
      service,
      fs
        .readFileSync(service, "utf8")
        .replace("import { UsersRepository }", 'import { OrdersService } from "../orders/orders.service";\nimport { UsersRepository }')
        .replace("constructor(private readonly repository: UsersRepository) {}", "constructor(private readonly repository: UsersRepository, private readonly orders: OrdersService) {}"),
    );
    const broken = await call(client, "check");
    expect(broken.text).toContain("app  FAILED");
    expect(broken.text).toContain("Nest can't resolve dependencies of the UsersService (UsersRepository, ?)");
    expect(broken.text).toMatch(/OrdersService is provided by OrdersModule \(src\/orders\/orders\.module\.ts:\d+\), which does not export it/);
  });
});

describe("MCP server when the app cannot be loaded", () => {
  it("answers from the source and says the app was not loaded", async () => {
    // A private copy: another test file maps the shared fixture with the env set, and its
    // stored map would, correctly, be reused here.
    const copy = path.join(FIXTURES, ".tmp-mcp-broken");
    fs.rmSync(copy, { recursive: true, force: true });
    fs.cpSync(fixture("broken-import"), copy, { recursive: true, filter: (source) => path.basename(source) !== ".nest-atlas" });
    const client = await connect(copy);
    try {
      const { text, isError } = await call(client, "overview");
      expect(isError).toBe(false);
      expect(text).toContain("1 app module, 1 app provider, 1 controller, 1 route.");
      expect(text).toContain("Note: the app could not be loaded (REQUIRED_SECRET is required), so this was read from the source alone.");
      expect((await call(client, "list", { what: "routes" })).text).toContain("GET /health -> check");
    } finally {
      await client.close();
      fs.rmSync(copy, { recursive: true, force: true });
    }
  });
});
