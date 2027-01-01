import { z } from "@hono/zod-openapi";

// The body of every error: a stable code. The web turns it into text; nothing internal ever travels in it.
export const ERROR_CODES = [
  "content_incomplete",
  "content_refused",
  "content_too_large",
  "content_unreadable",
  "diagram_limit_reached",
  "internal_error",
  "invalid_request",
  "method_not_allowed",
  "not_found",
  "origin_not_allowed",
  "service_unavailable",
  "too_many_requests",
  "unauthorized",
  "unsupported_media_type",
  "upgrade_required",
] as const;

export const ErrorBody = z.object({ error: z.enum(ERROR_CODES) }).openapi("Error");
export type ErrorBody = z.infer<typeof ErrorBody>;

// For a failure from before there is an app to handle it.
export const internalError = () => Response.json({ error: "internal_error" } satisfies ErrorBody, { status: 500 });

export const errorResponse = (description: string) => ({
  description,
  content: { "application/json": { schema: ErrorBody } },
});

// What any route may answer besides its own.
export const commonResponses = () => ({
  405: errorResponse("The path exists and does not take that method; `Allow` lists the ones it takes"),
  500: errorResponse("Something failed inside. The detail stays in the log"),
});

// The same for a route that asks for a session, and how the contract says that it does.
export const SESSION = "session";
export const privateRoute = {
  security: [{ [SESSION]: [] }],
};
export const privateResponses = () => ({
  ...commonResponses(),
  401: errorResponse("There is no valid session. It never says why"),
  503: errorResponse("Something the API needs does not answer. Worth trying again"),
});
