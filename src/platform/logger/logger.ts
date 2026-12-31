export type LogFields = Record<string, string | number | boolean>;

export interface Logger {
  info(event: string, fields?: LogFields): void;
  error(event: string, fields?: LogFields): void;
}

const write = (level: "info" | "error", event: string, fields: LogFields = {}) =>
  console.log(JSON.stringify({ ...fields, level, event }));

// One JSON object per line. It only takes flat values, so no whole object (a diagram, a person, an error) fits in.
export const logger: Logger = {
  info: (event, fields) => write("info", event, fields),
  error: (event, fields) => write("error", event, fields),
};

// What may be logged of an error: its class and its code. The message, the stack and the query it carries may hold
// connection data or what a person wrote.
export function describeError(error: unknown): LogFields {
  if (!(error instanceof Error)) return { errorType: typeof error };
  const code = "code" in error && typeof error.code === "string" ? error.code : undefined;
  return { errorType: error.constructor.name, ...(code ? { errorCode: code } : {}) };
}
