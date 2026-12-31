import postgres from "postgres";
import { DatabaseUnavailableError, type Database, type Sql } from "./database.ts";

const TIMEOUT_SECONDS = 3;

export interface PostgresOptions {
  url: string;
  preparedStatements: boolean;
}

export function createPostgresDatabase({ url, preparedStatements }: PostgresOptions): Database {
  return {
    async use(work) {
      const client = postgres(url, {
        max: 1,
        prepare: preparedStatements,
        // Saves a round trip per connection. Turn it on when a query first sends or reads an array.
        fetch_types: false,
        connect_timeout: TIMEOUT_SECONDS,
        query_timeout: TIMEOUT_SECONDS,
        cancel_timeout: 1,
        // By default notices go to the console, outside the logger.
        onnotice: () => undefined,
      });
      const sql: Sql = async <Row extends object>(strings: TemplateStringsArray, ...values: Parameters<Sql>[1][]) => [
        ...(await client<Row[]>(strings, ...values)),
      ];
      try {
        return await work(sql);
      } catch (error) {
        throw isUnavailable(error) ? new DatabaseUnavailableError(codeOf(error)) : error;
      } finally {
        await client.end({ timeout: 1 });
      }
    },
  };
}

const codeOf = (error: unknown) =>
  error instanceof Error && "code" in error && typeof error.code === "string" ? error.code : "UNKNOWN";

// Classes of SQLSTATE that speak of the server or the way in, not of the query: connection, credentials, database
// name, resources and shutdown.
const SERVER_STATE = /^(?:08|28|3D|53|57P)/;
const CLIENT_STATE = /^(?:CONNECT|CONNECTION_|QUERY_TIMEOUT|ECONN|ENOTFOUND|ETIMEDOUT|TLS_)/;

function isUnavailable(error: unknown): boolean {
  if (error instanceof postgres.PostgresError) return SERVER_STATE.test(codeOf(error));
  // Workers sockets reject with a plain error, without a code, when nobody listens on the other side.
  return CLIENT_STATE.test(codeOf(error)) || (error instanceof Error && !("code" in error) && isSocketError(error));
}

const isSocketError = (error: Error) =>
  /\b(?:connect|connection|socket|network|stream|proxy request)\b/i.test(error.message);
