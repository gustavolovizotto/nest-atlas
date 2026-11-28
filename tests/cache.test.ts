import * as fs from "node:fs";
import * as path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { buildAppMap } from "../dist/index";
import { fixture, FIXTURES } from "./helpers";

// A private copy inside fixtures/, so it still resolves fixtures/node_modules and can be edited freely.
const COPY = path.join(FIXTURES, ".tmp-cache-test");

describe("map cache", () => {
  beforeAll(() => {
    fs.rmSync(COPY, { recursive: true, force: true });
    fs.cpSync(fixture("basic"), COPY, {
      recursive: true,
      // Leave behind build output and the map other tests stored for the original fixture.
      filter: (source) => !["dist", ".nest-atlas"].includes(path.basename(source)),
    });
  });
  afterAll(() => fs.rmSync(COPY, { recursive: true, force: true }));

  it("reuses the stored map until a source file changes", async () => {
    const first = await buildAppMap({ cwd: COPY });
    expect(first.ok && first.fromCache).toBe(false);

    const second = await buildAppMap({ cwd: COPY });
    expect(second.ok && second.fromCache).toBe(true);
    if (!first.ok || !second.ok) throw new Error("expected both maps to build");
    expect(second.map).toEqual(first.map);

    const controller = path.join(COPY, "src", "users", "users.controller.ts");
    const source = fs.readFileSync(controller, "utf8");
    fs.writeFileSync(
      controller,
      source.replace("@Post()", '@Get("search")\n  search(): string[] {\n    return [];\n  }\n\n  @Post()'),
    );

    const third = await buildAppMap({ cwd: COPY });
    if (!third.ok) throw new Error("expected the edited app to map");
    expect(third.fromCache).toBe(false);
    expect(third.map.routes.map((route) => route.id)).toContain("GET /users/search");
  });

  it("does not read the cache when asked not to", async () => {
    await buildAppMap({ cwd: COPY });
    const fresh = await buildAppMap({ cwd: COPY, useCache: false });
    expect(fresh.ok && fresh.fromCache).toBe(false);
  });
});
