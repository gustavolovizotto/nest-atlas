# nest-atlas

**The architecture of your NestJS app, checked in seconds.**

NestJS resolves dependencies when the app starts. So a provider that was never registered, an import that closes a cycle, or a worker profile that lost a module all compile, pass lint, and fail later: at the next boot, or in the one environment nobody runs locally. And the rules that keep a large app in shape ("controllers do not touch repositories", "the domain does not import integrations") live in people's heads until a pull request quietly breaks them.

nest-atlas loads every app of your project, under every profile, in NestJS preview mode: nothing is instantiated, no database is opened, nothing listens on a port. It tells you which ones Nest cannot assemble and why, and checks the architecture rules your team wrote down.

```text
$ npx nest-atlas check

api                ok      5 modules, 2 routes, 0.7 s
worker             ok      4 modules, 1 routes, 0.7 s
worker / priority  ok      4 modules, 1 routes, 0.7 s
worker / batch     FAILED
  Nest can't resolve dependencies of the ReportConsumer (?, Clock). Please make sure that the
  argument ExportService at index [0] is available in the WorkerModule module.
  ExportService is provided by ReportsModule (src/modules/reports/reports.module.ts:5). In
  worker / batch, WorkerModule cannot reach it: ReportsModule is not among the modules
  WorkerModule imports here.

Rules
  error  handlers-registered
         AuditConsumer handles queue "audit" but is in the providers of no module, in any app or profile
         src/worker/consumers/audit.consumer.ts:7
         Fix: Add it to the providers of the module that owns it, and make sure that module is
         imported by the app that should run it.

1 of 4 apps or profiles cannot start, 1 new error.
```

It works for people, in CI, and for AI coding agents, which get the same check as a tool and are sent back to fix what they broke.

## Install

```bash
npm install -D nest-atlas
npx nest-atlas check
```

If the registry still serves an older version, the file attached to each [release](https://github.com/gustavolovizotto/nest-atlas/releases) is the same package:

```bash
npm install -D https://github.com/gustavolovizotto/nest-atlas/releases/download/v3.0.0/nest-atlas-3.0.0.tgz
```

Without any configuration it loads `src/app.module.ts` and applies the default rules. To declare your apps, layers and rules, start from a draft written from your source:

```bash
npx nest-atlas init --config
```

Requirements: Node.js 20 or newer, NestJS 10, 11 or 12, Express or Fastify.

## `atlas.config.json`

```jsonc
{
  // Every way the project runs. A profile is a set of environment variables that changes
  // which modules are loaded.
  "apps": [
    { "name": "api", "entry": "src/app.module.ts#AppModule" },
    {
      "name": "worker",
      "entry": "src/worker/worker.module.ts#WorkerModule",
      "profiles": [
        { "name": "default" },
        { "name": "batch", "env": { "WORKER_KIND": "batch" } }
      ]
    }
  ],

  // The project's own decorators.
  "vocabulary": {
    "handlers": [{ "decorator": "QueueConsumer", "kind": "queue" }],
    "publicRoute": ["Public"]
  },

  // Folders that hold one kind of module.
  "layers": {
    "domain": "src/modules/*",
    "integration": "src/integrations/*",
    "shared": "src/shared/*"
  },

  "rules": {
    "layer-imports": ["error", { "allow": { "domain": ["shared"], "integration": ["domain", "shared"] } }],
    "class-injects": ["error", { "from": "*Controller", "forbid": ["*Repository"] }],
    "not-visible": ["error", [{ "provider": "LedgerWriter", "outside": "BillingModule" }]],
    "routes-guarded": "warn"
  }
}
```

## Rules

| Rule | Default | Catches |
| --- | --- | --- |
| `no-circular-modules` | error | Modules that import each other |
| `no-circular-injection` | error | Providers that inject each other |
| `no-duplicate-provider` | error | The same class registered in two modules: two instances, diverging state |
| `handlers-registered` | error | A queue consumer, listener or job that no module registers, so it never runs |
| `layer-imports` | off | A module importing from a layer it may not import from |
| `class-injects` | off | A class matching a pattern injecting one it should not (a controller using a repository) |
| `not-visible` | off | A class that must stay inside its module being exported or injected elsewhere |
| `routes-guarded` | off | A route with no guard and no explicit public marker |
| `no-unused-exports` | off | An export nothing outside the module uses, in any app |
| `request-scope-budget` | off | Request scope spreading through the dependency chain |

Every violation comes with file and line, why it matters, and a direction for the fix.

**Why not ESLint or dependency-cruiser?** They see `import` statements between files. What is injectable, exported, global, or present in one profile and not another exists only in the graph Nest builds. They complement each other.

### Adopting it in an existing app

```bash
npx nest-atlas check --update-baseline
```

writes the current violations to `atlas.baseline.json`. From then on only new violations fail the check, and the file shrinks as the code is cleaned up. Turn a rule on in a codebase that already breaks it four hundred times, and fix it at your own pace.

## Architecture report

```bash
npx nest-atlas report
```

writes `atlas-report.html`: one self-contained file that opens offline. The module graph by layer, with cycles and forbidden imports marked; click a module to see what it imports and what imports it; the violations with filters and a "copy fix task" button that produces a ready prompt for an AI agent; a sortable table of how coupled each module is. It makes no network request, so it can be attached to a pull request as a CI artifact.

The report holds measured facts. With Claude Code, the `atlas-review` skill adds a written review on top (strengths, weaknesses, an ordered plan), and every point in it has to cite a fact from the report: a point that references nothing real is rejected.

```bash
npx nest-atlas init --skill
```

## For AI agents

```bash
npx nest-atlas init          # registers the MCP server in .mcp.json
npx nest-atlas init --hook   # Claude Code: check when the agent finishes
```

The MCP server gives the agent nine tools:

| Tool | For |
| --- | --- |
| `overview` | The shape of the app: layers, hubs, what applies to every route |
| `find` | Does a provider like this exist? Where, and how is it injected? |
| `describe` | Everything about one module, route, provider or entity |
| `list` | Modules, routes, entities, handlers or config keys, filtered and paged |
| `can_inject` | Can this module inject that provider? If not, exactly what has to change |
| `impact` | What depends on a provider, several levels deep |
| `check` | The full verification, in a second or two |
| `add_note` / `list_notes` | The team's notes about a module, route, provider or entity |

The hook closes the loop. When the agent is about to finish, the check runs; if the session broke something, the agent gets the error and goes back to fix it. It only counts what the session broke: failures that were there before are recorded at session start and ignored. And it speaks once per problem, so an agent that explains to you why a violation stands is not held in a loop.

`npx nest-atlas guidelines` writes how the app is wired into `AGENTS.md` / `CLAUDE.md`, generated from the map, with `--check` for CI.

## How it works

**The runtime engine** loads each root module in a separate process, in NestJS preview mode, with the environment of the profile, and reads the graph Nest assembles. Providers and controllers are not instantiated: no constructor runs, no connection opens. This is the authority on wiring, because it is what Nest will actually do, dynamic modules and library internals included.

**The static engine** reads the TypeScript source for what the graph does not carry: line numbers, signatures, DTO fields, your own decorators, entities (TypeORM and MikroORM), config keys, and what `main.ts` sets.

When an app cannot start, its rules are checked against the source, and the failure is explained from it: which module provides the missing class, or which two modules import each other.

Maps are cached per app and profile, and rebuilt only when a source file changes.

### How fast

Synthetic apps, three apps/profiles each, cold (no cache), on a laptop:

| App modules | `check` |
| --- | --- |
| 50 | 1.4 s |
| 150 | 2.6 s |
| 300 | 4.3 s |

With a warm cache the 300-module app takes 0.8 s. These are generated apps with simple modules; a real app's import time depends on what its files do when loaded. `node scripts/generate-app.mjs 300` reproduces them.

### What it does not do

- It never changes your source code, your database or your configuration.
- It makes no network requests and collects no telemetry.
- It never prints the value of an environment variable, only its name.
- Installing it runs no script. It writes only when asked: `init` (`.mcp.json`, `.claude/`, `atlas.config.json`), `guidelines` (its own section of your agent files), `report` (the HTML), `check --update-baseline`, and `add_note` (`.atlas/notes/`).

Code that runs while your files are being imported (top-level statements, `forRoot()` calls) does run, as it would in any tool that loads your app.

## Does it work?

Measured, with the criteria set before the code was written. Details and how to reproduce: [docs/EVALUATION.md](docs/EVALUATION.md).

**Catching defects: 20 of 20.** Twenty architecture defects of seven kinds, planted one at a time in a generated app of 150 modules, were all caught, in a median of 2.5 seconds, with no false positive on the clean app. Four more, of kinds the tool does not claim, were all missed: two because their rule was off, two because no rule exists for them (a module no app imports, two handlers for one route).

**Helping an AI agent: a small gain, at a cost.** On ten code-writing tasks in a 50-module app, Claude finished 10 of 10 with nest-atlas against 9 of 10 without, and took 36% longer and 17% more usage. Without the tool it never left an app that could not start; the one failure was a team rule it had no way to know (a controller injecting a repository). So for agents the claim is narrow: it tells them the rules of the house and checks that they were followed.

The defects, the tasks and the tool have the same author, and the apps are generated. The evidence is strongest for the check itself, as a tool for a team and its CI on an app big enough to have several roots, profiles nobody runs locally, and rules worth writing down.

## Limits

- There is no rule for a module that no app imports, nor for two handlers registered on the same route.
- An app that fails while its files are imported (environment validation at the top of a file) cannot be loaded without that environment. Its rules are still checked against the source; what dynamic modules register is then missing.
- In source-only mode, a list of modules built by code is read as everything it may contain, not what it contains under one profile.
- Entities: TypeORM and MikroORM. Prisma, Drizzle and Mongoose are not read.
- Rules are the built-in ones, configured. There is no plugin API for writing your own yet.
- GraphQL resolvers and microservice transports are not mapped as routes.
- `tsx` cannot load the app: esbuild does not emit the decorator metadata Nest needs. `ts-node` or a compiled build is used.
- Config keys read through a computed name are not detected.

## Commands

```text
nest-atlas check             Load every app and profile, apply the architecture rules
nest-atlas report            Write an interactive HTML report of the architecture
nest-atlas init              Register the MCP server (--config, --hook, --skill for the rest)
nest-atlas mcp               Start the MCP server on stdio
nest-atlas map               Print a map of one app
nest-atlas doctor            Check that the project can be mapped, and what to fix if not
nest-atlas guidelines        Write how the app is wired into AGENTS.md / CLAUDE.md
nest-atlas notes [--check]   List the team notes and flag orphaned ones
```

`nest-atlas --help` lists the options.

## Development

```bash
npm install
npm run fixtures:install   # NestJS 11 fixtures, plus NestJS 10, NestJS 12 and Fastify apps
npm test
```

## License

MIT
