import { createApi, createRoomContents } from "./api.ts";
import { ConfigurationError, loadConfig, type Config } from "./platform/config/config.ts";
import type { Env } from "./platform/config/env.ts";
import { createPostgresDatabase } from "./platform/db/postgres-database.ts";
import { internalError } from "./platform/http/errors.ts";
import { describeError, logger } from "./platform/logger/logger.ts";
import { DiagramRoom as Room } from "./rooms/diagram-room.ts";
import { createDoor } from "./rooms/door.ts";

let built: ReturnType<typeof createApi> | undefined;

// Once per isolate: the bindings do not change while it lives.
function apiFor(env: Env) {
  try {
    return (built ??= build(env));
  } catch (error) {
    if (error instanceof ConfigurationError) logger.error("invalid_configuration", { variable: error.variable });
    else logger.error("start_failed", describeError(error));
    return undefined;
  }
}

function build(env: Env) {
  const config = loadConfig(env);
  return createApi({
    auth: config.auth,
    database: databaseOf(config),
    rooms: createDoor(env.ROOMS),
    logger,
    ticketSecrets: config.ticketSecrets,
    webOrigins: config.webOrigins,
  });
}

const databaseOf = ({ databaseUrl, preparedStatements }: Config) =>
  createPostgresDatabase({ url: databaseUrl, preparedStatements });

// The runtime makes it, with nothing but the bindings: this is where it gets what it needs.
export class DiagramRoom extends Room {
  protected override readonly contents = createRoomContents(databaseOf(loadConfig(this.env)));
}

export default {
  fetch: (request, env, ctx) => apiFor(env)?.app.fetch(request, env, ctx) ?? internalError(),
  scheduled(_controller, env) {
    const api = apiFor(env);
    if (!api) throw new Error("The API could not start");
    return api.keepDatabaseActive();
  },
} satisfies ExportedHandler<Env>;
