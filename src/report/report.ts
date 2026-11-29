import * as fs from "node:fs";
import * as path from "node:path";
import { z } from "zod";
import { runCheck } from "../check/check";
import { toolVersion } from "../util/version";
import { buildReportData, type ReportData } from "./metrics";

/**
 * The architecture report: one self-contained HTML file. The page is a fixed template; only
 * the data changes. It makes no network request, so it can be opened offline and attached
 * to a pull request as it is.
 */

const TEMPLATE = path.join(__dirname, "..", "..", "assets", "report.html");
const PLACEHOLDER = "/*__NEST_ATLAS_DATA__*/null";

const RefList = z.array(z.string().min(1)).min(1);

/** What the review skill writes. Every item carries `refs`: the facts it rests on. */
export const AnalysisSchema = z
  .object({
    summary: z.string().min(1).max(1200),
    strengths: z
      .array(z.object({ title: z.string().min(1).max(140), detail: z.string().min(1).max(900), refs: RefList }).strict())
      .max(8),
    weaknesses: z
      .array(
        z
          .object({
            title: z.string().min(1).max(140),
            detail: z.string().min(1).max(900),
            impact: z.enum(["high", "medium", "low"]),
            refs: RefList,
          })
          .strict(),
      )
      .max(12),
    plan: z
      .array(z.object({ step: z.string().min(1).max(200), why: z.string().min(1).max(600), refs: RefList }).strict())
      .max(10),
  })
  .strict();
export type Analysis = z.infer<typeof AnalysisSchema>;

export class AnalysisError extends Error {}

/**
 * Checks the analysis against the facts. A reference must name something that exists in the
 * report: a violation key, a rule, a module, a layer, or an app/profile label. An item that
 * cites nothing real is rejected, which is what keeps the analysis from drifting into
 * architecture advice that would fit any codebase.
 */
export function validateAnalysis(raw: unknown, data: ReportData): Analysis {
  const parsed = AnalysisSchema.safeParse(raw);
  if (!parsed.success) {
    const problems = parsed.error.issues.map((issue) => `  - ${issue.path.join(".") || "(root)"}: ${issue.message}`);
    throw new AnalysisError(`The analysis does not have the expected shape:\n${problems.join("\n")}`);
  }
  const known = new Set<string>([
    ...data.violations.flatMap((violation) => [violation.key, violation.rule]),
    ...data.clean,
    ...data.layers,
    ...data.targets.flatMap((target) => [target.label, ...target.modules.map((mod) => mod.name)]),
  ]);
  const unknown: string[] = [];
  const check = (where: string, refs: string[]) => {
    for (const ref of refs) if (!known.has(ref)) unknown.push(`${where}: "${ref}"`);
  };
  parsed.data.strengths.forEach((item, index) => check(`strengths[${index}]`, item.refs));
  parsed.data.weaknesses.forEach((item, index) => check(`weaknesses[${index}]`, item.refs));
  parsed.data.plan.forEach((item, index) => check(`plan[${index}]`, item.refs));
  if (unknown.length > 0) {
    throw new AnalysisError(
      "These references do not match anything in the report. A reference must be a violation key, " +
        "a rule name, a module name, a layer or an app label, copied exactly:\n" +
        unknown.map((entry) => `  - ${entry}`).join("\n"),
    );
  }
  return parsed.data;
}

export function renderReport(data: ReportData): string {
  const template = fs.readFileSync(TEMPLATE, "utf8");
  if (!template.includes(PLACEHOLDER)) throw new Error("The report template is missing its data placeholder.");
  // `<` is escaped so that no text in the data can close the script element.
  const json = JSON.stringify(data).replace(/</g, "\\u003c");
  return template.replace(PLACEHOLDER, () => json);
}

export interface ReportOptions {
  cwd: string;
  useCache?: boolean;
  timeoutMs?: number;
  /** Path of an analysis JSON written by the review skill. */
  analysisFile?: string;
}

export async function buildReport(options: ReportOptions): Promise<{ data: ReportData; root: string }> {
  const result = await runCheck({ cwd: options.cwd, useCache: options.useCache, timeoutMs: options.timeoutMs });
  const data = buildReportData(result, toolVersion());
  if (options.analysisFile) {
    let raw: unknown;
    try {
      raw = JSON.parse(fs.readFileSync(path.resolve(options.cwd, options.analysisFile), "utf8"));
    } catch (error) {
      throw new AnalysisError(`Could not read the analysis file: ${error instanceof Error ? error.message : error}`);
    }
    data.analysis = validateAnalysis(raw, data);
  }
  return { data, root: result.root };
}
