# Evaluation

Three measurements, with what each one shows and what it does not. The criteria for the first
two were written down before the code they measure.

## 1. Does `check` catch architecture defects?

**Yes, for the kinds it claims: 20 of 20, in about 2.5 seconds each.**

A generated app of 150 modules (an API and a worker with two profiles) starts clean: the check
passes with zero violations. Twenty defects are then planted one at a time, each reverted
before the next, and the check is run after every one.

| Kind | Planted | Caught |
| --- | --- | --- |
| Injection without the import that makes it possible | 5 | 5 |
| A profile that lacks a module something in it needs | 2 | 2 |
| Cycles, between modules and between providers | 4 | 4 |
| Layer crossed, or a class injecting what it may not | 3 | 3 |
| The same class registered twice | 2 | 2 |
| A handler no module registers | 2 | 2 |
| Routes left without a guard | 2 | 2 |
| **Total** | **20** | **20** |

Median time 2.5 s, slowest 2.7 s, across three apps and profiles per run. After reverting
everything the app is clean again. The target set beforehand was all 20 in under 10 seconds.

Four more defects, of kinds the tool does not claim to catch with that configuration, were
run alongside. **It missed all four:**

| Kind | Why it was missed |
| --- | --- |
| A module that no app imports | No rule looks for it. A real gap. |
| Two handlers for the same method and path | No rule looks for it. A real gap. |
| Request scope spreading | The rule exists and was off in that configuration |
| An export nothing uses | The rule exists and was off in that configuration |

**What this does not show.** The defects and the tool have the same author, and the defects
are of the kinds the tool was built for. The result says the check does what it claims on
those; it does not say it catches every architecture mistake. The app is generated: its
modules are simple and regular, which is kinder than a real codebase.

Reproduce: `npm run build && node eval/defects.mjs 150`.

## 2. Does an AI agent do better with it?

**Barely, on this evidence: 10 of 10 tasks against 9 of 10, at a higher cost.**

Ten code-writing tasks on a generated app of 50 modules: use a service of another module,
create a feature module, add an event listener, register a provider in the worker, add a
route, and so on. Each ran in a fresh Claude Code session (Sonnet), once with only file tools
and once with the nest-atlas MCP server and hook as well. Neither had a shell, so neither
could start the app. A run counts as a success when, afterwards, every app and profile
starts, no rule has a new error, and the task's own acceptance check holds.

| | File tools only | With nest-atlas |
| --- | --- | --- |
| Success | 9 / 10 | 10 / 10 |
| Every app starts | 10 / 10 | 10 / 10 |
| No rule broken | 9 / 10 | 10 / 10 |
| Task done | 10 / 10 | 10 / 10 |
| Turns, mean | 9.2 | 10.8 |
| Seconds, mean | 15.3 | 20.8 |
| Cost of the set | $0.35 | $0.41 |

Reading it plainly:

- **The model wired NestJS correctly on its own in every task.** Not one run left an app that
  could not start. The failure this tool was first imagined for, an agent breaking dependency
  injection, did not happen here.
- **The one difference was a team rule.** Asked for a route that needed data, the agent
  without the tool injected a repository straight into a controller, which this app's rules
  forbid. It had no way to know. With the tool, it went through the service.
- **The tool cost time and money:** 36% slower and 17% more expensive, for one more success.
- One run per cell. A second run could move a result either way.

So for agents the honest claim is narrow: nest-atlas tells an agent the rules of the house,
which it cannot infer, and stops it when it breaks them. A sentence in `AGENTS.md` can do the
first part too; what it cannot do is verify.

In separate sessions where the prompt pushed the agent into a dependency-injection mistake,
the hook sent it back with the error and it reverted or reported the conflict to the user.
That shows the mechanism works, not how often it is needed.

**What this does not show.** A larger or messier app, a weaker model, an agent with a shell,
or longer tasks could all change the picture, in either direction. None was measured.

Reproduce: `npm run build && node eval/tasks.mjs` (needs the `claude` CLI; costs real usage).

## 3. Does an agent answer questions about the app better with it?

Measured on version 1, with the 13 tools it had then, on a private NestJS 11 app of about 100
source files. Sixteen questions about the app's structure, each asked twice per condition in
fresh read-only sessions: 64 sessions.

| | File tools only | With nest-atlas |
| --- | --- | --- |
| Correct | 30 / 32 | 32 / 32 |
| Round trips, mean | 3.9 | 2.4 |
| Seconds per question, mean | 10.0 | 7.7 |
| Total cost | $0.81 | $0.53 |

Both misses without the tool were the same question, "which modules are global?": the answer
is in how libraries behave at runtime, not in the project's source. Questions that cut across
many files got cheaper; one-file lookups got more expensive, because the tool definitions are
sent with every request. Version 3 cut the tools from 15 to 9 for that reason; this
measurement was not repeated on it.

The questions were written by the tool's author and are of the kind the tool targets.

Reproduce: `node eval/run.mjs --project <app> --questions <file.json> --out <dir>`;
`eval/questions.example.json` shows the format.

## Where the evidence points

The check is fast and catches what it says it catches: that part is solid. Its clearest use is
for a team and its CI, on an app large enough to have several roots, profiles nobody runs
locally, and rules worth writing down. For an AI agent working on a small, tidy app with a
strong model, the measured benefit is small, and it is not free.
