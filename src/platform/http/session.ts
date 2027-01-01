import type { Context, MiddlewareHandler } from "hono";
import { matchedRoutes } from "hono/route";
import type { ErrorBody } from "./errors.ts";

export interface SessionVariables {
  Variables: { userId?: string };
}

// Who is behind an Authorization header, or undefined when it does not prove it.
export type Identify = (authorization: string | undefined) => Promise<string | undefined>;

// Every route asks for a session unless it is listed as public, so one that is added and forgotten stays shut.
export const requireSession =
  (identify: Identify, publicRoutes: readonly string[]): MiddlewareHandler<SessionVariables> =>
  async (c, next) => {
    const route = matchedRoutes(c).find(({ method }) => method !== "ALL");
    // No route takes it: a 404 or a 405, which say nothing of anybody.
    if (!route || publicRoutes.includes(`${route.method} ${route.path}`)) return next();
    c.header("Cache-Control", "no-store");
    const userId = await identify(c.req.header("authorization"));
    if (userId === undefined)
      return c.json({ error: "unauthorized" } satisfies ErrorBody, 401, { "WWW-Authenticate": "Bearer" });
    c.set("userId", userId);
    return next();
  };

// The person of the session. It throws on a public route: nothing may run with an owner that is not there.
export function userOf(c: Context<SessionVariables>): string {
  const userId = c.get("userId");
  if (userId === undefined) throw new Error("This route has no session");
  return userId;
}
