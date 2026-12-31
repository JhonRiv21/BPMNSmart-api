import { createApi } from "./api.ts";
import { loadConfig } from "./platform/config/config.ts";
import type { Env } from "./platform/config/env.ts";
import { createPostgresDatabase } from "./platform/db/postgres-database.ts";
import { logger } from "./platform/logger/logger.ts";
import { DiagramRoom } from "./rooms/diagram-room.ts";

let api: ReturnType<typeof createApi> | undefined;

// Built once per isolate: the bindings do not change while it lives.
function apiFor(env: Env) {
  const config = loadConfig(env);
  return createApi({
    database: createPostgresDatabase({ url: config.databaseUrl, preparedStatements: config.preparedStatements }),
    enterRoom: (diagramId, request) => env.ROOMS.getByName(diagramId).fetch(request),
    logger,
    webOrigins: config.webOrigins,
  });
}

export { DiagramRoom };

export default {
  fetch: (request, env, ctx) => (api ??= apiFor(env)).app.fetch(request, env, ctx),
  scheduled: (_controller, env) => (api ??= apiFor(env)).keepDatabaseActive(),
} satisfies ExportedHandler<Env>;
