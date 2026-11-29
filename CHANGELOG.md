# Changelog

## 3.0.0 (in development)

The project's purpose changes from mapping the app to verifying its architecture.

- `nest-atlas check`: loads every app under every profile and applies the architecture rules. Explains a failed start from the source: which module provides the missing class, or which modules import each other.
- `atlas.config.json`: apps and profiles, the project's own decorators, layers and rules. `init --config` drafts one from the source.
- Ten rules, each configurable: `no-circular-modules`, `no-circular-injection`, `no-duplicate-provider`, `handlers-registered`, `layer-imports`, `class-injects`, `not-visible`, `routes-guarded`, `no-unused-exports`, `request-scope-budget`.
- Baseline (`check --update-baseline`): only new violations fail.
- `nest-atlas report`: interactive, self-contained HTML report. `--facts` prints the measured facts; `--analysis` adds a written review, validated against them.
- `atlas-review` skill for Claude Code (`init --skill`).
- Claude Code hook (`init --hook`): runs the check when the agent finishes and sends it back for what the session broke, once per problem.
- MikroORM entities. Handler decorators declared in the config. Module lists built by functions, spreads and conditions are read from source.
- Answers scale: a large app is summarized by layers and hubs, lists are paged.

Breaking:

- The MCP tools were reduced from 15 to 9 and renamed: `overview`, `find`, `describe`, `list`, `can_inject`, `impact`, `check`, `add_note`, `list_notes`. `diagnose` is replaced by `check`.
- The map schema is version 3; each map belongs to one app and profile.

## 2.0.0

Team notes anchored to the app's map.

- `add_note` tool: records what the code does not show, anchored to a module, provider, route, entity or the whole app. Stored as Markdown in `.atlas/notes/`.
- Notes come back in `describe_module`, `describe_route`, `find_provider`, `who_injects`, `describe_entity` and `app_overview`.
- `list_notes` tool and `nest-atlas notes` command list the notes and flag orphaned ones, whose target was renamed or removed. `notes --check` exits 1 for CI.

Breaking:

- The server is no longer read-only: `add_note` writes files in `.atlas/notes/`. Clients that auto-approve read-only tools will ask before running it. Every other tool is still read-only.
- The tool list grew from 13 to 15.
- The section written by `guidelines` changed its closing paragraph, so `guidelines --check` reports existing sections as out of date until they are regenerated.

## 1.1.0

- `nest-atlas guidelines`: writes a section describing how the app is wired into `AGENTS.md` and `CLAUDE.md`, generated from the map. Conventions are reported with how many cases follow them. Text outside the section's markers is never touched.
- `guidelines --check` exits 1 when the section is missing or no longer matches the app, for CI.
- `guidelines --print` and `--file`.

## 1.0.0

First release.

- MCP server over stdio with 13 read-only tools: `app_overview`, `list_modules`, `describe_module`, `list_routes`, `describe_route`, `find_provider`, `who_injects`, `how_to_use`, `list_entities`, `describe_entity`, `list_handlers`, `config_keys`, `diagnose`.
- Runtime engine: loads the root module in NestJS preview mode, in a separate process, and reads the module graph. Nothing is instantiated and no connection is opened.
- Static engine: reads the TypeScript source for locations, signatures, DTO fields, decorators, TypeORM entities, event and job handlers, config keys and `main.ts`.
- Source-only mode when the app cannot be loaded; every answer says so.
- Map cache keyed on the content of the source files.
- Commands: `init`, `mcp`, `map`, `doctor`.
- Tested on NestJS 10, 11 and 12, with Express and Fastify.
