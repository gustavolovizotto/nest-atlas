# Changelog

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
