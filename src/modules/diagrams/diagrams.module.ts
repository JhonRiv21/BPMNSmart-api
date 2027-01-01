import type { Database } from "../../platform/db/database.ts";
import { diagramRoutes } from "./http/diagram-routes.ts";
import { createPostgresDiagrams } from "./infrastructure/postgres-diagrams.ts";

export const createDiagramsModule = ({ database }: { database: Database }) => ({
  routes: diagramRoutes(createPostgresDiagrams(database)),
});
