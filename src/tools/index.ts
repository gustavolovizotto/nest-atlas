import { appOverview } from "./app-overview";
import { configKeys, describeEntity, listEntities, listHandlers } from "./data";
import { howToUse, whoInjects } from "./dependencies";
import { diagnose } from "./diagnose";
import { describeModule } from "./describe-module";
import { describeRoute } from "./describe-route";
import { findProvider } from "./find-provider";
import { listModules } from "./list-modules";
import { listRoutes } from "./list-routes";
import { addNote, listNotes } from "./notes";
import type { Tool } from "./shared";

export type { Tool, ToolContext } from "./shared";

export const TOOLS: Tool[] = [
  appOverview,
  listModules,
  describeModule,
  listRoutes,
  describeRoute,
  findProvider,
  whoInjects,
  howToUse,
  listEntities,
  describeEntity,
  listHandlers,
  configKeys,
  diagnose,
  listNotes,
  addNote,
];
