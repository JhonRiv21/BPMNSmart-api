import { UnavailableError } from "../unavailable.ts";

// The port to Postgres. Repositories know these types and nothing of the client behind them, so the production route
// (Hyperdrive, a pooler or HTTP) can change in one adapter.
export type SqlValue = string | number | boolean | Date | Uint8Array | null;

// Used only as a template: sql`select … where id = ${id}`. Every value travels as a parameter.
export type Sql = <Row extends object>(strings: TemplateStringsArray, ...values: SqlValue[]) => Promise<Row[]>;

export interface Database {
  // One connection for the whole piece of work, closed when it ends: a Worker cannot share it between requests.
  use<T>(work: (sql: Sql) => Promise<T>): Promise<T>;
  // The same, all or nothing. It takes two more round trips: only for what one statement cannot do.
  transaction<T>(work: (sql: Sql) => Promise<T>): Promise<T>;
}

// The database answered, and does not take this value: the same one will be refused again.
export class ValueRefusedError extends Error {
  readonly code: string;

  constructor(code: string) {
    super("The database refused a value");
    this.code = code;
  }
}

export class DatabaseUnavailableError extends UnavailableError {
  constructor(code: string) {
    super("The database", code);
  }
}
