import { spawnSync } from "node:child_process";
import * as path from "node:path";
import { describe, expect, it } from "vitest";
import { CLI, fixture } from "./helpers";

describe("doctor", () => {
  const doctor = (cwd: string) => spawnSync(process.execPath, [CLI, "doctor", "--cwd", cwd], { encoding: "utf8" });

  it("confirms a healthy project step by step", () => {
    const result = doctor(fixture("basic"));
    expect(result.status).toBe(0);
    expect(result.stdout).toMatch(/\[ ok \] Runtime graph\s+NestJS 11\.\S+ on express: \d+ graph nodes, 5 routes/);
    expect(result.stdout).toMatch(/\[ ok \] Source reading\s+\d+ files in src, 4 modules/);
    expect(result.stdout).toContain("[ ok ] TypeScript decorators");
    expect(result.stdout).toContain("nest-atlas can map this project");
  });

  it("warns, with what to do, when the app cannot be loaded but the source can be read", () => {
    const result = doctor(fixture("broken-import"));
    expect(result.status).toBe(0);
    expect(result.stdout).toMatch(/\[warn\] Runtime graph\s+could not load the app \(load-entry\): REQUIRED_SECRET is required/);
    expect(result.stdout).toContain("-> The app failed while its files were being imported.");
    expect(result.stdout).toMatch(/\[ ok \] Source reading/);
  });

  it("fails clearly outside a NestJS project", () => {
    const result = doctor(path.join(__dirname, ".."));
    expect(result.status).toBe(1);
    expect(result.stdout).toContain("[FAIL] Project");
    expect(result.stdout).toContain("nest-atlas cannot map this project yet");
  });
});
