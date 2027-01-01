import type { Database } from "../../platform/db/database.ts";
import { diagramRoutes } from "./http/diagram-routes.ts";
import { createPostgresContents, createPostgresDiagrams } from "./infrastructure/postgres-diagrams.ts";
import type { LiveContent } from "./ports/diagram-contents.ts";

export function createDiagramsModule({ database, live }: { database: Database; live: LiveContent }) {
  const diagrams = createPostgresDiagrams(database);
  return {
    routes: diagramRoutes(diagrams, live),
    // Only the owner for now; the share links add the rest.
    mayOpen: async (userId: string, diagramId: string) =>
      (await diagrams.find(userId, diagramId)) && { ownerId: userId, permission: "edit" as const },
  };
}

export const createDiagramContents = createPostgresContents;
