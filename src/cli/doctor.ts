import * as fs from "node:fs";
import * as path from "node:path";
import { cacheFileOf } from "../cache/cache";
import { runProbe } from "../probe/run-probe";
import { detectProject, ProjectDetectionError, type ProjectInfo } from "../project/detect";
import { scanDirectory } from "../static/scan";
import { toolVersion } from "../util/version";
import { STAGE_HINTS } from "./render";

type Status = "ok" | "warn" | "fail";
interface Check {
  status: Status;
  label: string;
  detail: string;
  /** What to do about it, when something is wrong. */
  fix?: string;
}

const MIN_NODE_MAJOR = 20;

function readJsonLoose(file: string): Record<string, unknown> | null {
  try {
    const text = fs
      .readFileSync(file, "utf8")
      .replace(/\/\*[\s\S]*?\*\//g, "")
      .replace(/(^|[^:"'\\])\/\/.*$/gm, "$1")
      .replace(/,(\s*[}\]])/g, "$1");
    return JSON.parse(text) as Record<string, unknown>;
  } catch {
    return null;
  }
}

function decoratorCheck(project: ProjectInfo): Check {
  const config = readJsonLoose(path.join(project.root, "tsconfig.json"));
  const options = (config?.compilerOptions ?? {}) as Record<string, unknown>;
  const label = "TypeScript decorators";
  if (!config) {
    return { status: "warn", label, detail: "tsconfig.json not found or unreadable" };
  }
  if (options.emitDecoratorMetadata === true && options.experimentalDecorators === true) {
    return { status: "ok", label, detail: "experimentalDecorators and emitDecoratorMetadata are on" };
  }
  return {
    status: "warn",
    label,
    detail: `not both set in tsconfig.json${config.extends ? ` (it extends ${String(config.extends)}, which may set them)` : ""}`,
    fix: "NestJS injection by type needs experimentalDecorators and emitDecoratorMetadata. Without them the app will not load.",
  };
}

function mcpCheck(project: ProjectInfo): Check {
  const label = "MCP registration";
  const config = readJsonLoose(path.join(project.root, ".mcp.json"));
  const servers = (config?.mcpServers ?? {}) as Record<string, unknown>;
  return "nest-atlas" in servers
    ? { status: "ok", label, detail: ".mcp.json has the nest-atlas server" }
    : {
        status: "warn",
        label,
        detail: "no nest-atlas server in .mcp.json",
        fix: "Run `nest-atlas init` so AI agents opened in this project find the server.",
      };
}

export interface DoctorResult {
  text: string;
  /** 0 when at least one engine can map the app. */
  exitCode: number;
}

/** Checks, step by step, whether nest-atlas can map this project, and says what to fix when it cannot. */
export async function runDoctor(options: { cwd: string; entry?: string }): Promise<DoctorResult> {
  const checks: Check[] = [];
  const nodeMajor = Number(process.versions.node.split(".")[0]);
  checks.push(
    nodeMajor >= MIN_NODE_MAJOR
      ? { status: "ok", label: "Node.js", detail: process.versions.node }
      : {
          status: "fail",
          label: "Node.js",
          detail: process.versions.node,
          fix: `nest-atlas needs Node.js ${MIN_NODE_MAJOR} or newer.`,
        },
  );

  let project: ProjectInfo;
  try {
    project = detectProject(options);
  } catch (error) {
    if (!(error instanceof ProjectDetectionError)) throw error;
    checks.push({ status: "fail", label: "Project", detail: error.message, fix: error.hint });
    return finish(checks, false);
  }
  checks.push({ status: "ok", label: "Project", detail: `${project.name} at ${project.root}` });
  checks.push(decoratorCheck(project));

  checks.push(
    project.loader
      ? {
          status: "ok",
          label: "How the app is loaded",
          detail:
            project.loader === "ts-node"
              ? `from source with ts-node: ${path.relative(project.root, project.entryFile)}`
              : `from the compiled build: ${path.relative(project.root, project.entryFile)}`,
        }
      : {
          status: "warn",
          label: "How the app is loaded",
          detail: "no way found; only the source will be read",
          fix: project.loaderProblem ?? undefined,
        },
  );

  let probeWorks = false;
  if (project.loader) {
    const probe = await runProbe(project);
    if (probe.ok) {
      probeWorks = true;
      const graph = probe.graph as { nodes?: object; entrypoints?: Record<string, unknown[]> };
      const routes = Object.values(graph.entrypoints ?? {}).flat().length;
      checks.push({
        status: probe.initError ? "warn" : "ok",
        label: "Runtime graph",
        detail:
          `NestJS ${probe.nestVersion}${probe.platform ? ` on ${probe.platform}` : ""}: ` +
          `${Object.keys(graph.nodes ?? {}).length} graph nodes, ${routes} routes, in ${probe.elapsedMs} ms` +
          (probe.initError ? `; app.init() reported: ${probe.initError}` : ""),
      });
    } else {
      checks.push({
        status: "warn",
        label: "Runtime graph",
        detail: `could not load the app (${probe.stage}): ${probe.message}`,
        fix: STAGE_HINTS[probe.stage],
      });
    }
  }

  let staticWorks = false;
  if (project.hasSource) {
    try {
      const facts = scanDirectory(project.sourceDir, { root: project.root, mainFile: project.mainFile });
      staticWorks = facts.modules.length > 0;
      checks.push({
        status: staticWorks ? "ok" : "warn",
        label: "Source reading",
        detail:
          `${facts.files} files in ${path.relative(project.root, project.sourceDir) || "."}, ` +
          `${facts.modules.length} modules, ${facts.classes.length} classes, in ${facts.elapsedMs} ms` +
          (facts.bootstrap ? "" : `; ${path.relative(project.root, project.mainFile)} not found, so bootstrap settings are unknown`),
        fix: staticWorks ? undefined : "No @Module classes were found. Check `sourceRoot` in nest-cli.json.",
      });
    } catch (error) {
      checks.push({
        status: "warn",
        label: "Source reading",
        detail: `failed: ${error instanceof Error ? error.message : String(error)}`,
      });
    }
  } else {
    checks.push({
      status: "warn",
      label: "Source reading",
      detail: `no TypeScript files under ${path.relative(project.root, project.sourceDir) || "."}`,
      fix: "File locations, DTO fields, entities and config keys come from the source. Set `sourceRoot` in nest-cli.json if the code lives elsewhere.",
    });
  }

  checks.push({
    status: "ok",
    label: "Map cache",
    detail: path.relative(project.root, cacheFileOf(project)),
  });
  checks.push(mcpCheck(project));

  const usable = probeWorks || staticWorks;
  if (!usable) {
    checks.push({
      status: "fail",
      label: "Result",
      detail: "neither the app nor its source could be mapped",
    });
  }
  return finish(checks, usable);
}

function finish(checks: Check[], usable: boolean): DoctorResult {
  const marks: Record<Status, string> = { ok: "[ ok ]", warn: "[warn]", fail: "[FAIL]" };
  const width = Math.max(...checks.map((check) => check.label.length));
  const lines = [`nest-atlas ${toolVersion()} doctor`, ""];
  for (const check of checks) {
    lines.push(`${marks[check.status]} ${check.label.padEnd(width)}  ${check.detail}`);
    if (check.fix) lines.push(`${" ".repeat(7 + width)}  -> ${check.fix}`);
  }
  const warnings = checks.filter((check) => check.status === "warn").length;
  lines.push(
    "",
    !usable
      ? "nest-atlas cannot map this project yet. Fix the items marked FAIL."
      : warnings > 0
        ? `nest-atlas can map this project, with ${warnings} ${warnings === 1 ? "thing" : "things"} to look at.`
        : "nest-atlas can map this project. Everything looks right.",
  );
  return { text: lines.join("\n"), exitCode: usable ? 0 : 1 };
}
