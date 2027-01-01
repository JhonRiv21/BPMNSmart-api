import postgres from "postgres";
import { DatabaseUnavailableError, ValueRefusedError, type Database, type Sql, type SqlValue } from "./database.ts";

const TIMEOUT_SECONDS = 3;

export interface PostgresOptions {
  url: string;
  preparedStatements: boolean;
}

export function createPostgresDatabase({ url, preparedStatements }: PostgresOptions): Database {
  const connected = async <T>(work: (client: postgres.Sql) => Promise<T>): Promise<T> => {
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
    try {
      return await work(client);
    } catch (error) {
      if (isUnavailable(error)) throw new DatabaseUnavailableError(codeOf(error));
      throw isRefused(error) ? new ValueRefusedError(codeOf(error)) : error;
    } finally {
      await client.end({ timeout: 1 });
    }
  };
  return {
    use: (work) => connected((client) => work(templateOf(client))),
    transaction: <T>(work: (sql: Sql) => Promise<T>) =>
      connected(async (client) => {
        // Kept apart because the type of begin() unwraps arrays of promises, which a T may be.
        let result: { value: T } | undefined;
        await client.begin(async (transaction) => {
          result = { value: await work(templateOf(transaction)) };
        });
        if (!result) throw new Error("The transaction ended without a result");
        return result.value;
      }),
  };
}

const templateOf =
  (client: postgres.Sql | postgres.TransactionSql): Sql =>
  async <Row extends object>(strings: TemplateStringsArray, ...values: SqlValue[]) => [
    ...(await client<Row[]>(strings, ...values)),
  ];

const codeOf = (error: unknown) =>
  error instanceof Error && "code" in error && typeof error.code === "string" ? error.code : "UNKNOWN";

// Classes of SQLSTATE that speak of the server or the way in, not of the query: connection, credentials, database
// name, resources and shutdown.
const SERVER_STATE = /^(?:08|28|3D|53|57P)/;
const CLIENT_STATE = /^(?:CONNECT|CONNECTION_|QUERY_TIMEOUT|ECONN|ENOTFOUND|ETIMEDOUT|TLS_)/;

// A value out of range or of the wrong kind, or one that a check of the table does not let through.
const VALUE_STATE = /^(?:22|23502$|23514$)/;
const isRefused = (error: unknown) => error instanceof postgres.PostgresError && VALUE_STATE.test(codeOf(error));

function isUnavailable(error: unknown): boolean {
  if (error instanceof postgres.PostgresError) return SERVER_STATE.test(codeOf(error));
  // Workers sockets reject with a plain error, without a code, when nobody listens on the other side.
  return CLIENT_STATE.test(codeOf(error)) || (error instanceof Error && !("code" in error) && isSocketError(error));
}

const isSocketError = (error: Error) =>
  /\b(?:connect|connection|socket|network|stream|proxy request)\b/i.test(error.message);
