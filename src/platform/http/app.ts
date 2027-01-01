import { OpenAPIHono } from "@hono/zod-openapi";
import { bodyLimit } from "hono/body-limit";
import type { MiddlewareHandler } from "hono";
import { cors } from "hono/cors";
import { HTTPException } from "hono/http-exception";
import { routePath } from "hono/route";
import { describeError, type Logger } from "../logger/logger.ts";
import { UnavailableError } from "../unavailable.ts";
import type { ErrorBody } from "./errors.ts";
import { requireSession, type Identify, type SessionVariables } from "./session.ts";

export interface AppOptions {
  webOrigins: string[];
  identify: Identify;
  // As "GET /health", with the path as Hono writes it. Every other route asks for a session.
  publicRoutes: readonly string[];
  logger: Logger;
}

// A router whose invalid inputs answer with our error body and not with the validator's.
export const createRouter = () =>
  new OpenAPIHono<SessionVariables>({
    defaultHook: (result, c) =>
      result.success ? undefined : c.json({ error: "invalid_request" } satisfies ErrorBody, 400),
  });

// Enough for the longest title, however it is escaped.
const smallBody = bodyLimit({
  maxSize: 8 * 1024,
  onError: (c) => c.json({ error: "content_too_large" } satisfies ErrorBody, 413),
});

// JSON is UTF-8. Read as such, anything else would be stored with its characters changed and no warning.
const utf8Body: MiddlewareHandler = async (c, next) => {
  const charset = /;\s*charset\s*=\s*"?([^";\s]+)/i.exec(c.req.header("content-type") ?? "")?.[1];
  let valid = charset === undefined || /^utf-?8$/i.test(charset);
  try {
    new TextDecoder("utf-8", { fatal: true }).decode(await c.req.arrayBuffer());
  } catch {
    valid = false;
  }
  return valid ? next() : c.json({ error: "invalid_request" } satisfies ErrorBody, 400);
};

// For the routes that take JSON.
export const jsonBody: MiddlewareHandler[] = [smallBody, utf8Body];

export function createApp({ webOrigins, identify, publicRoutes, logger }: AppOptions) {
  const app = createRouter();
  const allowOrigins = cors({
    origin: webOrigins,
    allowMethods: ["GET", "POST", "PUT", "PATCH", "DELETE"],
    allowHeaders: ["Authorization", "Content-Type"],
    // Without this, a page cannot read how long it has to wait.
    exposeHeaders: ["Retry-After"],
    // How long the browser may skip asking again; two hours is the most Chrome accepts.
    maxAge: 7200,
  });

  // CORS does not apply to a WebSocket, and touching the headers of a 101 response would drop its socket.
  app.use((c, next) => (c.req.header("upgrade") ? next() : allowOrigins(c, next)));
  app.use(requireSession(identify, publicRoutes));

  app.notFound((c) => c.json({ error: "not_found" } satisfies ErrorBody, 404));
  app.onError((error, c) => {
    // What Hono itself refuses before the handler: a body that is not JSON, or that says it is something else.
    if (error instanceof HTTPException && error.status === 415)
      return c.json({ error: "unsupported_media_type" } satisfies ErrorBody, 415);
    if (error instanceof HTTPException && error.status < 500)
      return c.json({ error: "invalid_request" } satisfies ErrorBody, 400);
    if (error instanceof UnavailableError) {
      logger.error("dependency_unavailable", { route: routePath(c), ...describeError(error) });
      return c.json({ error: "service_unavailable" } satisfies ErrorBody, 503);
    }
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
