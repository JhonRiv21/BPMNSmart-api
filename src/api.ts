import { createAuthModule, type AuthOptions } from "./modules/auth/auth.module.ts";
import { createDiagramContents, createDiagramsModule } from "./modules/diagrams/diagrams.module.ts";
import { createHealthModule } from "./modules/health/health.module.ts";
import type { Database } from "./platform/db/database.ts";
import { createApp, refuseOtherMethods } from "./platform/http/app.ts";
import type { Logger } from "./platform/logger/logger.ts";
import type { RoomContents, Rooms } from "./rooms/ports.ts";
import { roomRoutes } from "./rooms/room-routes.ts";
import { createTickets } from "./rooms/ticket.ts";

// The only routes that do not ask for a session. The one of a room asks for a ticket, which a session gives.
export const PUBLIC_ROUTES = ["GET /health", "GET /rooms/:diagramId"];

export interface ApiDependencies {
  auth: AuthOptions;
  database: Database;
  rooms: Rooms;
  ticketSecrets: string[];
  logger: Logger;
  webOrigins: string[];
}

// Every route of the API, over the dependencies it is given. It imports nothing of the Workers runtime, so
// scripts/openapi.mjs builds the contract from these same routes in plain Node.
export function createApi({ auth: authOptions, database, rooms, logger, ticketSecrets, webOrigins }: ApiDependencies) {
  const diagrams = createDiagramsModule({ database, live: rooms });
  const health = createHealthModule({ database, logger });
  const auth = createAuthModule({ ...authOptions, logger });
  const app = createApp({ webOrigins, logger, identify: auth.identify, publicRoutes: PUBLIC_ROUTES });
  app.route("/", health.routes);
  app.route("/", auth.routes);
  app.route("/", diagrams.routes);
  app.route(
    "/",
    roomRoutes({
      webOrigins,
      rooms,
      logger,
      tickets: createTickets(ticketSecrets),
      mayOpen: diagrams.mayOpen,
    }),
  );
  refuseOtherMethods(app);
  return { app, keepDatabaseActive: health.keepDatabaseActive };
}

// What the room reads from Postgres and writes there. It runs inside its object, away from the routes.
export const createRoomContents = (database: Database): RoomContents => createDiagramContents(database);
