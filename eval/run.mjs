#!/usr/bin/env node
// Measures whether an AI agent answers questions about a NestJS app better with nest-atlas than
// without it. Each question runs twice in a fresh, read-only Claude Code session:
//   baseline: the agent has Read, Grep and Glob.
//   atlas:    the same tools plus the nest-atlas MCP server.
// An answer is correct when it matches every `expect` pattern of the question.
//
// Usage: node eval/run.mjs --project <dir> --questions <file.json> --out <dir>
//                          [--model sonnet] [--arms baseline,atlas] [--concurrency 3] [--only id,id]
//
// Needs the `claude` CLI, logged in, and `npm run build` done. Every run costs real usage.
import { spawn } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

const here = dirname(fileURLToPath(import.meta.url));
const { values } = parseArgs({
  options: {
    project: { type: "string" },
    questions: { type: "string" },
    out: { type: "string" },
    model: { type: "string", default: "sonnet" },
    arms: { type: "string", default: "baseline,atlas" },
    concurrency: { type: "string", default: "3" },
    only: { type: "string" },
  },
});
if (!values.project || !values.questions || !values.out) {
  console.error("Usage: node eval/run.mjs --project <dir> --questions <file.json> --out <dir>");
  process.exit(1);
}

const project = resolve(values.project);
const out = resolve(values.out);
mkdirSync(out, { recursive: true });
const cli = join(here, "..", "dist", "cli", "index.js").replaceAll("\\", "/");
const only = values.only?.split(",");
const questions = JSON.parse(readFileSync(values.questions, "utf8")).filter((q) => !only || only.includes(q.id));

const BUILT_IN = ["Read", "Grep", "Glob"];
const ARMS = {
  baseline: { servers: {}, allowed: BUILT_IN },
  atlas: {
    servers: { "nest-atlas": { command: "node", args: [cli, "mcp"] } },
    allowed: [...BUILT_IN, "mcp__nest-atlas"],
  },
};

const PROMPT_SUFFIX =
  "\n\nAnswer from this repository as it is right now. Be concise and specific: name the exact " +
  "classes, modules, routes or files. Do not modify anything.";

function ask(question, armName) {
  const arm = ARMS[armName];
  const configFile = join(out, `mcp-${armName}.json`);
  writeFileSync(configFile, JSON.stringify({ mcpServers: arm.servers }));
  const args = [
    "-p",
    "--output-format", "json",
    "--model", values.model,
    "--tools", BUILT_IN.join(","),
    "--allowedTools", arm.allowed.join(","),
    // Only the servers of this arm: the user's own connectors would add noise and tokens.
    "--mcp-config", configFile,
    "--strict-mcp-config",
    // Project settings only: personal memory and instructions must not leak answers in.
    "--setting-sources", "project",
    "--no-session-persistence",
  ];
  return new Promise((done) => {
    const started = Date.now();
    const child = spawn("claude", args, { cwd: project, shell: true, stdio: ["pipe", "pipe", "pipe"] });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (chunk) => (stdout += chunk));
    child.stderr.on("data", (chunk) => (stderr += chunk));
    child.on("close", () => {
      let parsed = null;
      try {
        parsed = JSON.parse(stdout);
      } catch {
        // reported below as a failed run
      }
      const usage = parsed?.usage ?? {};
      done({
        id: question.id,
        arm: armName,
        ok: Boolean(parsed) && !parsed.is_error,
        answer: parsed?.result ?? "",
        error: parsed ? null : (stderr || stdout).slice(0, 500),
        turns: parsed?.num_turns ?? null,
        costUsd: parsed?.total_cost_usd ?? null,
        // Everything the model read, cached or not, plus what it wrote.
        tokens:
          (usage.input_tokens ?? 0) +
          (usage.cache_read_input_tokens ?? 0) +
          (usage.cache_creation_input_tokens ?? 0) +
          (usage.output_tokens ?? 0),
        outputTokens: usage.output_tokens ?? null,
        seconds: Math.round((Date.now() - started) / 100) / 10,
      });
    });
    child.stdin.end(question.question + PROMPT_SUFFIX);
  });
}

function grade(question, answer) {
  const missing = (question.expect ?? []).filter((pattern) => !new RegExp(pattern, "i").test(answer));
  return { correct: missing.length === 0, missing };
}

const jobs = questions.flatMap((question) =>
  values.arms.split(",").map((arm) => ({ question, arm })),
);
const results = [];
let next = 0;
async function worker() {
  while (next < jobs.length) {
    const { question, arm } = jobs[next++];
    const run = await ask(question, arm);
    const graded = grade(question, run.answer);
    results.push({ ...run, ...graded });
    console.log(
      `${run.ok ? (graded.correct ? "PASS" : "MISS") : "FAIL"}  ${arm.padEnd(8)} ${question.id.padEnd(22)} ` +
        `${run.turns ?? "?"} turns, ${run.tokens} tokens, ${run.seconds}s` +
        (graded.correct ? "" : `  missing: ${graded.missing.join(" | ")}`),
    );
  }
}
await Promise.all(Array.from({ length: Number(values.concurrency) }, worker));

results.sort((a, b) => a.id.localeCompare(b.id) || a.arm.localeCompare(b.arm));
writeFileSync(join(out, "results.json"), JSON.stringify({ model: values.model, results }, null, 2));

const median = (numbers) => {
  const sorted = numbers.filter((n) => n !== null).sort((a, b) => a - b);
  return sorted.length ? sorted[Math.floor(sorted.length / 2)] : null;
};
console.log(`\nModel: ${values.model}. ${questions.length} questions.`);
for (const arm of values.arms.split(",")) {
  const runs = results.filter((run) => run.arm === arm);
  const total = (field) => runs.reduce((sum, run) => sum + (run[field] ?? 0), 0);
  console.log(
    `${arm.padEnd(8)} correct ${runs.filter((run) => run.correct).length}/${runs.length}` +
      `  median turns ${median(runs.map((run) => run.turns))}` +
      `  median tokens ${median(runs.map((run) => run.tokens))}` +
      `  median seconds ${median(runs.map((run) => run.seconds))}` +
      `  total cost $${total("costUsd").toFixed(2)}`,
  );
}
