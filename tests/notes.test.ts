import { spawnSync } from "node:child_process";
import * as fs from "node:fs";
import * as path from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { AppMap } from "../dist/index";
import { checkNotes, loadNotes, resolveAnchor, writeNote } from "../dist/notes/store";
import { CLI, fixture, FIXTURES, mapOf } from "./helpers";

const copyBasic = (target: string) => {
  fs.rmSync(target, { recursive: true, force: true });
  fs.cpSync(fixture("basic"), target, {
    recursive: true,
    filter: (source) => !["dist", ".nest-atlas", ".atlas"].includes(path.basename(source)),
  });
};

describe("anchors", () => {
  let map: AppMap;
  beforeAll(async () => {
    map = await mapOf("basic");
  });
  const canonical = (raw: string) => {
    const resolution = resolveAnchor(map, raw);
    return resolution.ok ? resolution.anchor.canonical : null;
  };

  it("accepts each kind and returns it spelled the way the app spells it", () => {
    expect(canonical("module:usersmodule")).toBe("module:UsersModule");
    expect(canonical("provider:UsersService")).toBe("provider:UsersService");
    expect(canonical("provider:userscontroller")).toBe("provider:UsersController");
    expect(canonical("route:get /users/:id")).toBe("route:GET /users/:id");
    expect(canonical("APP")).toBe("app");
  });

  it("rejects what does not exist, with the closest names", () => {
    const missing = resolveAnchor(map, "provider:UserService");
    expect(missing).toMatchObject({ ok: false, reason: 'No provider or controller "UserService" in this app.' });
    expect(resolveAnchor(map, "module:users")).toMatchObject({ ok: false, suggestions: ["module:UsersModule"] });
    expect(resolveAnchor(map, "route:PUT /nowhere").ok).toBe(false);
    // Library classes are not the team's to annotate.
    expect(resolveAnchor(map, "provider:ModuleRef").ok).toBe(false);
  });

  it("rejects text that is not an anchor", () => {
    const result = resolveAnchor(map, "UsersService");
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.reason).toContain("is not an anchor");
  });
});

describe("note files", () => {
  const DIR = path.join(FIXTURES, ".tmp-notes-store");
  let map: AppMap;
  beforeAll(async () => {
    map = await mapOf("basic");
  });
  beforeEach(() => fs.mkdirSync(DIR, { recursive: true }));
  afterEach(() => fs.rmSync(DIR, { recursive: true, force: true }));

  const anchor = (raw: string) => {
    const resolution = resolveAnchor(map, raw);
    if (!resolution.ok) throw new Error(resolution.reason);
    return resolution.anchor;
  };

  it("writes a readable Markdown file and reads it back", () => {
    const note = writeNote(DIR, {
      anchor: anchor("module:UsersModule"),
      title: "Users are soft-deleted",
      body: "Never issue DELETE on the users table.\nUse the archive flow.",
      now: new Date("2026-11-28T12:00:00Z"),
    });
    expect(note.file).toBe(".atlas/notes/usersmodule-users-are-soft-deleted.md");
    expect(fs.readFileSync(path.join(DIR, note.file), "utf8")).toBe(
      "---\nanchor: module:UsersModule\ntitle: Users are soft-deleted\ncreated: 2026-11-28\n---\n\n" +
        "Never issue DELETE on the users table.\nUse the archive flow.\n",
    );
    expect(loadNotes(DIR)).toEqual([note]);
  });

  it("never overwrites: a second note with the same name gets a suffix", () => {
    const input = { anchor: anchor("app"), title: "Same title", body: "first version" };
    const first = writeNote(DIR, input);
    const second = writeNote(DIR, { ...input, body: "second version" });
    expect(second.file).not.toBe(first.file);
    expect(loadNotes(DIR)).toHaveLength(2);
  });

  it("keeps the file inside the notes folder whatever the title says", () => {
    const note = writeNote(DIR, { anchor: anchor("app"), title: "../../etc/passwd <script>", body: "harmless text" });
    expect(note.file).toMatch(/^\.atlas\/notes\/[a-z0-9-]+\.md$/);
    expect(fs.readdirSync(path.join(DIR, ".atlas", "notes"))).toHaveLength(1);
  });

  it("ignores files that are not notes and flags a note whose anchor is gone", () => {
    const dir = path.join(DIR, ".atlas", "notes");
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, "README.md"), "# not a note");
    fs.writeFileSync(
      path.join(dir, "old.md"),
      "---\nanchor: provider:LegacyBillingService\ntitle: Do not call directly\ncreated: 2026-01-10\n---\n\nIt batches.\n",
    );
    writeNote(DIR, { anchor: anchor("provider:UsersService"), title: "Fine", body: "still here" });
    const checked = checkNotes(map, loadNotes(DIR));
    expect(checked.map(({ note, orphan }) => [note.anchor, orphan !== null])).toEqual([
      ["provider:LegacyBillingService", true],
      ["provider:UsersService", false],
    ]);
  });
});

describe("notes through the MCP server", () => {
  const COPY = path.join(FIXTURES, ".tmp-notes-mcp");
  let client: Client;
  const call = async (name: string, args: Record<string, unknown> = {}) => {
    const result = await client.callTool({ name, arguments: args });
    return (result.content as { text: string }[]).map((part) => part.text).join("\n");
  };

  beforeAll(async () => {
    copyBasic(COPY);
    client = new Client({ name: "notes-tests", version: "0.0.0" });
    await client.connect(
      new StdioClientTransport({ command: process.execPath, args: [CLI, "mcp", "--cwd", COPY], stderr: "pipe" }),
    );
  });
  afterAll(async () => {
    await client.close();
    fs.rmSync(COPY, { recursive: true, force: true });
  });

  it("marks add_note as the only tool that writes", async () => {
    const { tools } = await client.listTools();
    const writers = tools.filter((tool) => tool.annotations?.readOnlyHint === false).map((tool) => tool.name);
    expect(writers).toEqual(["add_note"]);
    expect(tools.find((tool) => tool.name === "add_note")?.annotations?.destructiveHint).toBe(false);
  });

  it("starts with no notes and answers as before", async () => {
    expect(await call("list_notes")).toContain("No team notes yet");
    expect(await call("describe_module", { name: "UsersModule" })).not.toContain("Team notes");
  });

  it("saves a note and returns it in later answers about the same thing", async () => {
    const saved = await call("add_note", {
      anchor: "module:usersmodule",
      title: "Users are soft-deleted",
      body: "Never issue DELETE on the users table. Use the archive flow instead.",
    });
    expect(saved).toContain("Saved .atlas/notes/usersmodule-users-are-soft-deleted.md, anchored to module:UsersModule.");
    expect(fs.existsSync(path.join(COPY, ".atlas", "notes", "usersmodule-users-are-soft-deleted.md"))).toBe(true);

    const described = await call("describe_module", { name: "UsersModule" });
    expect(described).toContain("Team notes (1), written by people and agents who worked on this:");
    expect(described).toMatch(/- Users are soft-deleted \[\d{4}-\d{2}-\d{2}\]\n    Never issue DELETE on the users table\./);
    // A note on one module does not leak into another.
    expect(await call("describe_module", { name: "OrdersModule" })).not.toContain("Team notes");
  });

  it("attaches notes to routes, providers and the whole app", async () => {
    await call("add_note", { anchor: "route:POST /users", title: "Idempotent by email", body: "A second POST with the same email returns the existing user." });
    await call("add_note", { anchor: "provider:UsersService", title: "list() is cached", body: "Results are cached for 60 seconds; do not rely on it right after a write." });
    await call("add_note", { anchor: "app", title: "All times are UTC", body: "Convert at the edge, never in services." });

    expect(await call("describe_route", { path: "/users", method: "POST" })).toContain("- Idempotent by email");
    expect(await call("find_provider", { query: "UsersService" })).toContain("- list() is cached");
    expect(await call("who_injects", { name: "UsersService" })).toContain("- list() is cached");
    const overview = await call("app_overview");
    expect(overview).toContain("- All times are UTC");
    expect(overview).toContain("The team keeps 4 notes about this app (list_notes)");
    // The module answer points at notes on its parts without repeating them.
    expect(await call("describe_module", { name: "UsersModule" })).toMatch(/There are also 2 notes on things inside it \(.*provider:UsersService.*\)/);
  });

  it("refuses an anchor that does not exist, and a duplicate title", async () => {
    const wrong = await call("add_note", { anchor: "provider:UserService", title: "Typo in the name", body: "This should not be saved anywhere." });
    expect(wrong).toContain("Note not saved.");
    expect(wrong).toContain("Did you mean: provider:UsersService");

    const duplicate = await call("add_note", { anchor: "app", title: "all times are utc", body: "Trying to save the same thing twice." });
    expect(duplicate).toContain("already has a note with this title");
    expect(fs.readdirSync(path.join(COPY, ".atlas", "notes"))).toHaveLength(4);
  });

  it("flags a note as orphaned when the code it describes is renamed", async () => {
    const service = path.join(COPY, "src", "users", "users.repository.ts");
    await call("add_note", { anchor: "provider:UsersRepository", title: "Reads go to the replica", body: "Writes must use the primary connection." });
    for (const file of ["users.repository.ts", "users.service.ts", "users.module.ts"]) {
      const full = path.join(COPY, "src", "users", file);
      fs.writeFileSync(full, fs.readFileSync(full, "utf8").replaceAll("UsersRepository", "UsersStore"));
    }
    expect(fs.existsSync(service)).toBe(true);

    const orphans = await call("list_notes", { orphans: true });
    expect(orphans).toContain("1 note, 1 orphaned:");
    expect(orphans).toContain('ORPHANED: No provider or controller "UsersRepository" in this app.');

    const all = await call("list_notes", { query: "utc" });
    expect(all).toContain("- app: All times are UTC");
    expect(all).not.toContain("ORPHANED");
  });
});

describe("notes command", () => {
  const COPY = path.join(FIXTURES, ".tmp-notes-cli");
  const run = (...args: string[]) =>
    spawnSync(process.execPath, [CLI, "notes", "--cwd", COPY, ...args], { encoding: "utf8" });
  const noteFile = (name: string, anchor: string) => {
    const dir = path.join(COPY, ".atlas", "notes");
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, name), `---\nanchor: ${anchor}\ntitle: A note\ncreated: 2026-11-28\n---\n\nText.\n`);
  };
  beforeEach(() => copyBasic(COPY));
  afterEach(() => fs.rmSync(COPY, { recursive: true, force: true }));

  it("says so when there are none", () => {
    const result = run("--check");
    expect(result.status).toBe(0);
    expect(result.stdout).toContain("No team notes");
  });

  it("lists notes and passes --check while every anchor exists", () => {
    noteFile("a.md", "module:UsersModule");
    const result = run("--check");
    expect(result.status).toBe(0);
    expect(result.stdout).toContain("[  ok  ] module:UsersModule: A note (.atlas/notes/a.md)");
    expect(result.stdout).toContain("1 note, all anchored to something that exists.");
  });

  it("--check fails on an orphaned note, for CI", () => {
    noteFile("a.md", "module:UsersModule");
    noteFile("b.md", "module:BillingModule");
    const listed = run();
    expect(listed.status).toBe(0);
    expect(listed.stdout).toContain("[ORPHAN] module:BillingModule: A note");
    const checked = run("--check");
    expect(checked.status).toBe(1);
    expect(checked.stdout).toContain("1 of 2 notes point at something that no longer exists.");
  });
});
