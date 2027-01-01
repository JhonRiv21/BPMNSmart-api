import { createAuthModule, type AuthOptions } from "./modules/auth/auth.module.ts";
import { createDiagramsModule } from "./modules/diagrams/diagrams.module.ts";
import { createHealthModule } from "./modules/health/health.module.ts";
import type { Database } from "./platform/db/database.ts";
import { createApp, refuseOtherMethods } from "./platform/http/app.ts";
import type { Logger } from "./platform/logger/logger.ts";
import { roomRoutes, type EnterRoom } from "./rooms/room-routes.ts";

// The only routes that do not ask for a session. The session of a room comes with its permissions, in block B02.
export const PUBLIC_ROUTES = ["GET /health", "GET /rooms/:diagramId"];

export interface ApiDependencies {
  auth: AuthOptions;
  database: Database;
  enterRoom: EnterRoom;
  logger: Logger;
  webOrigins: string[];
}

// Every route of the API, over the dependencies it is given. It imports nothing of the Workers runtime, so
// scripts/openapi.mjs builds the contract from these same routes in plain Node.
export function createApi({ auth: authOptions, database, enterRoom, logger, webOrigins }: ApiDependencies) {
  const health = createHealthModule({ database, logger });
  const auth = createAuthModule({ ...authOptions, logger });
  const app = createApp({ webOrigins, logger, identify: auth.identify, publicRoutes: PUBLIC_ROUTES });
  app.route("/", health.routes);
  app.route("/", auth.routes);
  app.route("/", createDiagramsModule({ database }).routes);
  app.route("/", roomRoutes({ webOrigins, enter: enterRoom }));
  refuseOtherMethods(app);
  return { app, keepDatabaseActive: health.keepDatabaseActive };
}
