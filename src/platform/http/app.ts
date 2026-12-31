import { OpenAPIHono } from "@hono/zod-openapi";
import { cors } from "hono/cors";
import { routePath } from "hono/route";
import { describeError, type Logger } from "../logger/logger.ts";
import type { ErrorBody } from "./errors.ts";

export interface AppOptions {
  webOrigins: string[];
  logger: Logger;
}

// A router whose invalid inputs answer with our error body and not with the validator's.
export const createRouter = () =>
  new OpenAPIHono({
    defaultHook: (result, c) =>
      result.success ? undefined : c.json({ error: "invalid_request" } satisfies ErrorBody, 400),
  });

export function createApp({ webOrigins, logger }: AppOptions) {
  const app = createRouter();
  const allowOrigins = cors({ origin: webOrigins, allowMethods: ["GET"] });

  // CORS does not apply to a WebSocket, and touching the headers of a 101 response would drop its socket.
  app.use((c, next) => (c.req.header("upgrade") ? next() : allowOrigins(c, next)));

  app.notFound((c) => c.json({ error: "not_found" } satisfies ErrorBody, 404));
  app.onError((error, c) => {
    logger.error("unhandled_error", { route: routePath(c), ...describeError(error) });
    return c.json({ error: "internal_error" } satisfies ErrorBody, 500);
  });
  return app;
}

// To be called once every route is in place: a path that exists, asked with another method, says so instead of 404.
export function refuseOtherMethods(app: ReturnType<typeof createApp>): void {
  const methods = new Map<string, Set<string>>();
  for (const { path, method } of app.routes) {
    if (method === "ALL") continue;
    const known = methods.get(path) ?? new Set(["OPTIONS"]);
    known.add(method);
    if (method === "GET") known.add("HEAD");
    methods.set(path, known);
  }
  for (const [path, known] of methods)
    app.all(path, (c) =>
      c.json({ error: "method_not_allowed" } satisfies ErrorBody, 405, { Allow: [...known].sort().join(", ") }),
    );
}
