import { spawn } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import type { ProjectInfo } from "../project/detect";
import type { ProbeRequest, ProbeResult } from "./probe-child";

export interface RunProbeOptions {
  timeoutMs?: number;
}

const DEFAULT_TIMEOUT_MS = 60_000;
const OUTPUT_TAIL_CHARS = 2_000;

/**
 * Loads the project's root module in a separate process and returns what Nest knows about it.
 * A separate process keeps the user's code, loaders and side effects out of ours, and lets us
 * enforce a timeout.
 */
export function runProbe(project: ProjectInfo, options: RunProbeOptions = {}): Promise<ProbeResult> {
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const workDir = fs.mkdtempSync(path.join(os.tmpdir(), "nest-atlas-"));
  const outFile = path.join(workDir, "probe-result.json");
  const request: ProbeRequest = {
    root: project.root,
    entryFile: project.entryFile,
    exportName: project.exportName,
    outFile,
  };
  const childScript = path.join(__dirname, "probe-child.js");

  return new Promise<ProbeResult>((resolve) => {
    const child = spawn(process.execPath, [...project.nodeArgs, childScript], {
      cwd: project.root,
      env: {
        ...process.env,
        ...project.env,
        NEST_ATLAS_PROBE_REQUEST: JSON.stringify(request),
      },
      stdio: ["ignore", "pipe", "pipe"],
      windowsHide: true,
    });

    let output = "";
    const collect = (chunk: Buffer) => {
      output = (output + chunk.toString("utf8")).slice(-OUTPUT_TAIL_CHARS);
    };
    child.stdout.on("data", collect);
    child.stderr.on("data", collect);

    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      child.kill();
    }, timeoutMs);

    const finish = (result: ProbeResult) => {
      clearTimeout(timer);
      fs.rmSync(workDir, { recursive: true, force: true });
      resolve(result);
    };

    child.on("error", (error) => {
      finish({ ok: false, stage: "load-nest", message: error.message, stack: [] });
    });

    child.on("close", (code) => {
      if (fs.existsSync(outFile)) {
        try {
          finish(JSON.parse(fs.readFileSync(outFile, "utf8")) as ProbeResult);
          return;
        } catch {
          // fall through to the generic failure below
        }
      }
      const tail = output.trim().split("\n").slice(-8);
      finish({
        ok: false,
        stage: "load-entry",
        message: timedOut
          ? `The app did not finish loading within ${timeoutMs} ms.`
          : `The probe process exited with code ${code} before reporting a result.`,
        stack: tail,
      });
    });
  });
}
