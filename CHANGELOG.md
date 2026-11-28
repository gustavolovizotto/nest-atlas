# Changelog

## 1.0.0

First release.

- MCP server over stdio with 13 read-only tools: `app_overview`, `list_modules`, `describe_module`, `list_routes`, `describe_route`, `find_provider`, `who_injects`, `how_to_use`, `list_entities`, `describe_entity`, `list_handlers`, `config_keys`, `diagnose`.
- Runtime engine: loads the root module in NestJS preview mode, in a separate process, and reads the module graph. Nothing is instantiated and no connection is opened.
- Static engine: reads the TypeScript source for locations, signatures, DTO fields, decorators, TypeORM entities, event and job handlers, config keys and `main.ts`.
- Source-only mode when the app cannot be loaded; every answer says so.
- Map cache keyed on the content of the source files.
- Commands: `init`, `mcp`, `map`, `doctor`.
- Tested on NestJS 10, 11 and 12, with Express and Fastify.
