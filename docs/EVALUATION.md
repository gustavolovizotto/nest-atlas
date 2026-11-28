# Evaluation

Does an AI agent answer questions about a NestJS app better with nest-atlas than without it?

## Method

- **Subject app:** a private NestJS 11 application with TypeORM: 3 domain modules, 7 controllers, 24 routes, 5 entities, about 100 source files excluding tests. Its code is not part of this repository.
- **Questions:** 16, about structure: which module provides a class, which routes a controller handles, what runs on every route, whether a module can inject a provider, which routes are public, DTO validators, environment variables, tables, response fields, constructor dependencies, class location, global modules. Each has a list of patterns the answer must contain.
- **Two conditions**, each in a fresh Claude Code session with no memory and only the project's own settings:
  - *baseline*: the agent has `Read`, `Grep` and `Glob`.
  - *atlas*: the same tools plus the nest-atlas MCP server.
- **Model:** Claude Sonnet, through `claude -p`.
- **Runs:** every question twice per condition, 64 sessions.
- **Grading:** automatic. An answer is correct when it matches every expected pattern.

The harness is [eval/run.mjs](../eval/run.mjs).

## Results

| | baseline | atlas |
| --- | --- | --- |
| Correct | 30 / 32 | 32 / 32 |
| Round trips, median (mean) | 4 (3.9) | 2 (2.4) |
| Tokens per question, median (mean) | 23,395 (25,743) | 21,182 (24,469) |
| Seconds per question, median (mean) | 9.2 (10.0) | 7.0 (7.7) |
| Total cost | $0.81 | $0.53 |

Tokens count everything the model read across all requests of a session, cached or not, plus its output.

### Per question

Mean tokens over the two runs.

| Question | baseline | atlas | change |
| --- | --- | --- | --- |
| can a module inject a provider | 38,833 | 21,109 | -46% |
| which routes are public | 54,758 | 37,197 | -32% |
| DTO validators of a field | 31,743 | 21,719 | -32% |
| which modules are global | 29,268 | 21,080 | -28% |
| app-wide guards and filters | 28,518 | 21,144 | -26% |
| response DTO of a route | 23,413 | 21,088 | -10% |
| routes of a controller | 23,362 | 21,247 | -9% |
| constructor dependencies | 28,073 | 26,438 | -6% |
| entity tables | 21,673 | 20,809 | -4% |
| environment variables | 41,141 | 40,365 | -2% |
| total number of routes | 19,729 | 21,825 | +11% |
| which module provides a class | 14,041 | 20,619 | +47% |
| guard on one route | 14,259 | 21,062 | +48% |
| file and line of a class | 13,454 | 20,467 | +52% |
| direct dependents of a provider | 15,522 | 28,239 | +82% |
| repositories registered for a module | 14,099 | 27,104 | +92% |

## Reading the numbers

**Accuracy.** Both baseline misses were the same question, in both runs: "which modules are global?". The agent found `ConfigModule` (marked `isGlobal: true` in the source) and missed modules that libraries register as global internally. That fact is not in the project's source. Apart from it, on an app of this size, the agent was right without the tool.

**Cost and speed.** With the tool the agent needed fewer round trips and the set cost about a third less. The saving is concentrated in questions that cut across many files.

**The fixed cost.** The tool definitions take about 2,500 tokens, sent with every request of a session. For a question one `Grep` can answer, that overhead is larger than the saving: nest-atlas was more expensive in 6 of the 16 questions.

## What this does not show

- **Selection.** The questions were written by the tool's author and are the kind the tool targets. A different set would give different numbers.
- **One app, small.** About 100 files. The expectation that the gain grows with the size of the app is untested.
- **Reading, not writing.** These are questions with a known answer. Whether the agent writes fewer wiring mistakes when it has the tool, which is the reason the tool exists, has not been measured.
- **Two runs per cell.** Enough to see that the pattern repeats, not enough for statistics.
- **One model.**

## Run it on your app

```bash
npm run build
node eval/run.mjs --project /path/to/your/app --questions your-questions.json --out eval/out/run1
```

`eval/questions.example.json` shows the format, with questions for `fixtures/basic`. Every session uses your Claude Code account.
