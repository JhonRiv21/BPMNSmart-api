import { z } from "@hono/zod-openapi";

// The body of every error: a stable code. The web turns it into text; nothing internal ever travels in it.
export const ERROR_CODES = [
  "internal_error",
  "invalid_request",
  "method_not_allowed",
  "not_found",
  "origin_not_allowed",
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
