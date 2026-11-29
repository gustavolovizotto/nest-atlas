import { spawnSync } from "node:child_process";
import * as fs from "node:fs";
import * as path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { CLI, fixture, FIXTURES } from "./helpers";

function copyOf(name: string, as: string): string {
  const target = path.join(FIXTURES, `.tmp-hook-${as}`);
  fs.rmSync(target, { recursive: true, force: true });
  fs.cpSync(fixture(name), target, { recursive: true, filter: (source) => ![".nest-atlas", "dist"].includes(path.basename(source)) });
  return target;
}

/** Runs the hook the way Claude Code does: the event as JSON on stdin. */
function hook(cwd: string, event: "SessionStart" | "Stop", session = "s1") {
  const result = spawnSync(process.execPath, [CLI, "hook", "--cwd", cwd], {
    encoding: "utf8",
    input: JSON.stringify({ hook_event_name: event, session_id: session, cwd }),
  });
  return { status: result.status, decision: result.stdout.trim() ? (JSON.parse(result.stdout) as { decision: string; reason: string }) : null };
}

const SERVICE = path.join("src", "users", "users.service.ts");
const breakInjection = (root: string) => {
  const file = path.join(root, SERVICE);
  fs.writeFileSync(
    file,
    fs
      .readFileSync(file, "utf8")
      .replace("import { UsersRepository }", 'import { OrdersService } from "../orders/orders.service";\nimport { UsersRepository }')
      .replace("constructor(private readonly repository: UsersRepository) {}", "constructor(private readonly repository: UsersRepository, private readonly orders: OrdersService) {}"),
  );
};

describe("agent hook", () => {
  const root = copyOf("basic", "basic");
  const original = fs.readFileSync(path.join(root, SERVICE), "utf8");
  afterAll(() => fs.rmSync(root, { recursive: true, force: true }));

  it("stays silent while the session breaks nothing", () => {
    expect(hook(root, "SessionStart")).toEqual({ status: 0, decision: null });
    expect(hook(root, "Stop")).toEqual({ status: 0, decision: null });
  });

  it("sends the agent back when the session breaks injection, with the error and what to do", () => {
    breakInjection(root);
    const { status, decision } = hook(root, "Stop");
    expect(status).toBe(0);
    expect(decision?.decision).toBe("block");
    expect(decision?.reason).toContain("was passing these points when this session started and fails them now:");
    expect(decision?.reason).toContain("app no longer starts");
    // The same edit also closes a cycle between the two services, and the rules say so.
    expect(decision?.reason).toContain("Providers inject each other: OrdersService -> UsersService -> OrdersService");
    expect(decision?.reason).toContain("Nest can't resolve dependencies of the UsersService (UsersRepository, ?)");
    expect(decision?.reason).toContain("OrdersService is provided by OrdersModule");
    expect(decision?.reason).toContain("Fix what this session introduced");
  });

  it("gives up after three attempts instead of trapping the agent", () => {
    expect(hook(root, "Stop").decision?.decision).toBe("block");
    expect(hook(root, "Stop").decision?.decision).toBe("block");
    expect(hook(root, "Stop").decision).toBeNull();
  });

  it("goes quiet once the problem is fixed, and counts again if it comes back", () => {
    fs.writeFileSync(path.join(root, SERVICE), original);
    expect(hook(root, "Stop").decision).toBeNull();
    breakInjection(root);
    expect(hook(root, "Stop").decision?.decision).toBe("block");
    fs.writeFileSync(path.join(root, SERVICE), original);
  });

  it("does not hold a session responsible for what was already broken", () => {
    const broken = copyOf("advanced", "advanced");
    try {
      // The advanced fixture has circular imports before the session starts.
      expect(hook(broken, "SessionStart", "s2").decision).toBeNull();
      expect(hook(broken, "Stop", "s2").decision).toBeNull();
    } finally {
      fs.rmSync(broken, { recursive: true, force: true });
    }
  });

  it("treats a session it never saw start as starting now", () => {
    breakInjection(root);
    try {
      expect(hook(root, "Stop", "never-started").decision).toBeNull();
    } finally {
      fs.writeFileSync(path.join(root, SERVICE), original);
    }
  });

  it("never fails the agent when it cannot run", () => {
    const result = spawnSync(process.execPath, [CLI, "hook", "--cwd", path.join(FIXTURES, "does-not-exist")], { encoding: "utf8", input: "not json" });
    expect(result.status).toBe(0);
    expect(result.stdout).toBe("");
  });
});

describe("init --hook and --skill", () => {
  let root: string;
  beforeAll(() => {
    root = copyOf("basic", "setup");
  });
  afterAll(() => fs.rmSync(root, { recursive: true, force: true }));
  const init = (...args: string[]) => spawnSync(process.execPath, [CLI, "init", "--cwd", root, ...args], { encoding: "utf8" });
  const settings = () => JSON.parse(fs.readFileSync(path.join(root, ".claude", "settings.json"), "utf8")) as { hooks: Record<string, { hooks: { command: string }[] }[]>; permissions?: unknown };

  it("registers the hook for session start and stop, keeping what was there", () => {
    fs.mkdirSync(path.join(root, ".claude"), { recursive: true });
    fs.writeFileSync(
      path.join(root, ".claude", "settings.json"),
      JSON.stringify({ permissions: { allow: ["Read"] }, hooks: { Stop: [{ hooks: [{ type: "command", command: "echo done" }] }] } }),
    );
    const result = init("--hook");
    expect(result.stdout).toContain("Updated");
    expect(result.stdout).toContain("not installed in this project");
    const written = settings();
    expect(written.permissions).toEqual({ allow: ["Read"] });
    expect(written.hooks.Stop?.map((entry) => entry.hooks[0]?.command)).toEqual(["echo done", expect.stringMatching(/dist\/cli\/index\.js" hook$/)]);
    expect(written.hooks.SessionStart).toHaveLength(1);
  });

  it("does nothing the second time", () => {
    const before = fs.readFileSync(path.join(root, ".claude", "settings.json"), "utf8");
    expect(init("--hook").stdout).toContain("Already up to date:");
    expect(fs.readFileSync(path.join(root, ".claude", "settings.json"), "utf8")).toBe(before);
  });

  it("installs the review skill where Claude Code finds it", () => {
    expect(init("--skill").stdout).toContain("Created");
    const skill = fs.readFileSync(path.join(root, ".claude", "skills", "atlas-review", "SKILL.md"), "utf8");
    expect(skill).toMatch(/^---\nname: atlas-review\ndescription: /);
    expect(skill).toContain("npx nest-atlas report --facts");
    expect(skill).toContain("npx nest-atlas report --analysis .atlas/review.json");
    expect(init("--skill").stdout).toContain("Already up to date:");
  });
});
