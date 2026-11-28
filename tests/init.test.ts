import { spawnSync } from "node:child_process";
import * as fs from "node:fs";
import * as path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { CLI, fixture, FIXTURES } from "./helpers";

const COPY = path.join(FIXTURES, ".tmp-init-test");
const CONFIG = path.join(COPY, ".mcp.json");
const init = (...args: string[]) =>
  spawnSync(process.execPath, [CLI, "init", "--cwd", COPY, ...args], { encoding: "utf8" });
const readConfig = () => JSON.parse(fs.readFileSync(CONFIG, "utf8")) as { mcpServers: Record<string, unknown> };

describe("init", () => {
  beforeEach(() => {
    fs.rmSync(COPY, { recursive: true, force: true });
    fs.cpSync(fixture("basic"), COPY, {
      recursive: true,
      filter: (source) => !["dist", ".nest-atlas"].includes(path.basename(source)),
    });
  });
  afterEach(() => fs.rmSync(COPY, { recursive: true, force: true }));

  it("creates .mcp.json with a server entry that starts the MCP server", () => {
    const result = init();
    expect(result.status).toBe(0);
    expect(result.stdout).toContain("Created");
    const entry = readConfig().mcpServers["nest-atlas"] as { command: string; args: string[] };
    expect(entry.command).toBe("node");
    expect(entry.args.at(-1)).toBe("mcp");
    // Not installed in the fixture: the entry is machine-specific and init has to say so.
    expect(result.stdout).toContain("not installed in this project");
  });

  it("keeps the servers that were already configured", () => {
    fs.writeFileSync(CONFIG, JSON.stringify({ mcpServers: { other: { command: "x" } }, extra: true }));
    expect(init().stdout).toContain("Added the nest-atlas server");
    const config = readConfig() as { mcpServers: Record<string, unknown>; extra?: boolean };
    expect(config.mcpServers.other).toEqual({ command: "x" });
    expect(config.mcpServers["nest-atlas"]).toBeDefined();
    expect(config.extra).toBe(true);
  });

  it("does nothing the second time", () => {
    init();
    const before = fs.readFileSync(CONFIG, "utf8");
    expect(init().stdout).toContain("already has the nest-atlas server");
    expect(fs.readFileSync(CONFIG, "utf8")).toBe(before);
  });

  it("only shows the configuration with --print", () => {
    const result = init("--print");
    expect(result.stdout).toContain('"nest-atlas"');
    expect(fs.existsSync(CONFIG)).toBe(false);
  });

  it("refuses to touch a .mcp.json it cannot parse", () => {
    fs.writeFileSync(CONFIG, "{ not json");
    const result = init();
    expect(result.status).toBe(1);
    expect(result.stderr).toContain("not valid JSON");
    expect(fs.readFileSync(CONFIG, "utf8")).toBe("{ not json");
  });
});
