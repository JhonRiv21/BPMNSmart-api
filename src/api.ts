import { createHealthModule } from "./modules/health/health.module.ts";
import type { Database } from "./platform/db/database.ts";
import { createApp, refuseOtherMethods } from "./platform/http/app.ts";
import type { Logger } from "./platform/logger/logger.ts";
import { roomRoutes, type EnterRoom } from "./rooms/room-routes.ts";

export interface ApiDependencies {
  database: Database;
  enterRoom: EnterRoom;
  logger: Logger;
  webOrigins: string[];
}

// Every route of the API, over the dependencies it is given. It imports nothing of the Workers runtime, so
// scripts/openapi.mjs builds the contract from these same routes in plain Node.
export function createApi({ database, enterRoom, logger, webOrigins }: ApiDependencies) {
  const health = createHealthModule({ database, logger });
  const app = createApp({ webOrigins, logger });
  app.route("/", health.routes);
  app.route("/", roomRoutes({ webOrigins, enter: enterRoom }));
  refuseOtherMethods(app);
  return { app, keepDatabaseActive: health.keepDatabaseActive };
}
