import { spawnSync } from "node:child_process";
import * as fs from "node:fs";
import * as path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { END_MARK, extractBlock, placeBlock, START_MARK } from "../dist/guidelines/apply";
import { generateGuidelines } from "../dist/guidelines/generate";
import { CLI, fixture, FIXTURES, mapOf } from "./helpers";

const input = async (name: string) => ({
  map: await mapOf(name),
  scripts: { build: "nest build", test: "jest", "migration:run": "typeorm migration:run" },
  packageManager: "yarn",
  aliases: ["@shared/*"],
  testFiles: ["src/users/__tests__/a.spec.ts", "src/users/__tests__/b.spec.ts", "src/orders/__tests__/c.spec.ts"],
});

describe("generated guidelines", () => {
  it("describes the modules, their imports and exports, and the direction of dependencies", async () => {
    const text = generateGuidelines(await input("basic"));
    expect(text).toContain("NestJS 11.");
    expect(text).toContain("4 modules, 2 controllers, 5 routes");
    expect(text).toContain("- `OrdersModule` (`src/orders/orders.module.ts`): imports `UsersModule`; exports nothing; 2 routes");
    expect(text).toContain("- `SharedModule` (`src/shared/shared.module.ts`), global: imports nothing; exports `ClockService`");
    expect(text).toContain("Dependencies between feature modules, as they are today: `OrdersModule` -> `UsersModule`.");
  });

  it("states what applies to the whole app, including what main.ts sets", async () => {
    const text = generateGuidelines(await input("basic"));
    expect(text).toContain("- Global modules, injectable everywhere without importing: `SharedModule`.");
    expect(text).toContain("- `AuthGuard` (guard) runs on every route; it is registered in `AppModule` (`src/auth/auth.guard.ts`). Do not add it to controllers.");
    expect(text).toContain("- Every route path is prefixed with `/api` (set in `src/main.ts`).");
    expect(text).toContain("- Global pipes set in `src/main.ts`: `new ValidationPipe({ whitelist: true })`.");
  });

  it("reports conventions with how many cases follow them, and stays silent below the threshold", async () => {
    const text = generateGuidelines(await input("basic"));
    expect(text).toContain("`@Public` (1 of 5 routes)");
    expect(text).toContain("- Handlers declare their return type (all 5).");
    expect(text).toContain("`*.service.ts` for services (all 3)");
    expect(text).toContain("- Tests live in a `__tests__/` folder next to the code (all 3 test files).");
    expect(text).toContain("- Import aliases from tsconfig: `@shared/*`.");
    // Two controllers are not enough to call anything a convention.
    expect(text).not.toContain("for controllers");
  });

  it("lists everyday commands in full and the others by name", async () => {
    const text = generateGuidelines(await input("basic"));
    expect(text).toContain("- `yarn build`: `nest build`");
    expect(text).toContain("- `yarn test`: `jest`");
    expect(text).toContain("- Other scripts: `migration:run`.");
  });

  it("is deterministic and carries no timestamp", async () => {
    const first = generateGuidelines(await input("basic"));
    const second = generateGuidelines(await input("basic"));
    expect(second).toBe(first);
    expect(first).not.toMatch(/20\d\d-\d\d-\d\d/);
  });

  it("says so when it was generated without loading the app", async () => {
    const data = await input("basic");
    data.map.engine.probe = null;
    expect(generateGuidelines(data)).toContain("The app could not be loaded when this was generated");
  });

  it("includes event handlers when the app has them", async () => {
    const text = generateGuidelines(await input("advanced"));
    expect(text).toContain("- Work outside HTTP requests: 1 event handler (see the `list_handlers` tool).");
  });
});

describe("placing the block in a file", () => {
  it("appends to existing text and leaves it untouched", () => {
    const result = placeBlock("# My rules\n\nWritten by hand.\n", "generated");
    expect(result).toBe(`# My rules\n\nWritten by hand.\n\n${START_MARK}\ngenerated\n${END_MARK}\n`);
  });

  it("replaces an earlier block in place, keeping what is before and after", () => {
    const before = `intro\n\n${START_MARK}\nold\n${END_MARK}\n\noutro\n`;
    const after = placeBlock(before, "new");
    expect(after).toBe(`intro\n\n${START_MARK}\nnew\n${END_MARK}\n\noutro\n`);
    expect(extractBlock(after)).toBe("new");
  });

  it("finds no block in a file without markers", () => {
    expect(extractBlock("# plain file")).toBeNull();
    expect(placeBlock("", "x")).toBe(`${START_MARK}\nx\n${END_MARK}\n`);
  });
});

describe("guidelines command", () => {
  const COPY = path.join(FIXTURES, ".tmp-guidelines-test");
  const run = (...args: string[]) =>
    spawnSync(process.execPath, [CLI, "guidelines", "--cwd", COPY, ...args], { encoding: "utf8" });
  const agents = () => fs.readFileSync(path.join(COPY, "AGENTS.md"), "utf8");

  beforeEach(() => {
    fs.rmSync(COPY, { recursive: true, force: true });
    fs.cpSync(fixture("basic"), COPY, {
      recursive: true,
      filter: (source) => !["dist", ".nest-atlas"].includes(path.basename(source)),
    });
  });
  afterEach(() => fs.rmSync(COPY, { recursive: true, force: true }));

  it("creates AGENTS.md when the project has no agent file", () => {
    const result = run();
    expect(result.status).toBe(0);
    expect(result.stdout).toContain("AGENTS.md: created with the guidelines block");
    expect(agents()).toContain("## How this NestJS app is wired");
    expect(run("--check").status).toBe(0);
  });

  it("writes into every agent file that exists and keeps hand-written text", () => {
    fs.writeFileSync(path.join(COPY, "AGENTS.md"), "# Team rules\n\nCommit messages in English.\n");
    fs.writeFileSync(path.join(COPY, "CLAUDE.md"), "See AGENTS.md.\n");
    const result = run();
    expect(result.stdout).toContain("AGENTS.md: guidelines block updated");
    expect(result.stdout).toContain("CLAUDE.md: guidelines block updated");
    expect(agents()).toMatch(/^# Team rules\n\nCommit messages in English\.\n\n<!-- nest-atlas:start -->/);
    expect(fs.readFileSync(path.join(COPY, "CLAUDE.md"), "utf8")).toContain("See AGENTS.md.");
  });

  it("--check fails once the app changes, and passes again after regenerating", () => {
    run();
    const controller = path.join(COPY, "src", "users", "users.controller.ts");
    fs.writeFileSync(
      controller,
      fs.readFileSync(controller, "utf8").replace("@Post()", '@Get("search")\n  search(): string[] {\n    return [];\n  }\n\n  @Post()'),
    );
    const stale = run("--check");
    expect(stale.status).toBe(1);
    expect(stale.stdout).toContain("AGENTS.md: OUT OF DATE");
    expect(stale.stdout).toContain("Run `npx nest-atlas guidelines`");

    expect(run().stdout).toContain("AGENTS.md: guidelines block updated");
    expect(agents()).toContain("6 routes");
    expect(run("--check").status).toBe(0);
  });

  it("--check reports a file that has no block", () => {
    fs.writeFileSync(path.join(COPY, "AGENTS.md"), "# nothing generated here\n");
    const result = run("--check");
    expect(result.status).toBe(1);
    expect(result.stdout).toContain("AGENTS.md: MISSING");
  });

  it("--print shows the block and writes nothing; --file picks the target", () => {
    const printed = run("--print");
    expect(printed.stdout).toContain("## How this NestJS app is wired");
    expect(fs.existsSync(path.join(COPY, "AGENTS.md"))).toBe(false);

    run("--file", "docs/ai.md");
    expect(fs.readFileSync(path.join(COPY, "docs", "ai.md"), "utf8")).toContain(START_MARK);
    expect(fs.existsSync(path.join(COPY, "AGENTS.md"))).toBe(false);
  });
});
