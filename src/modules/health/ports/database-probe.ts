export interface DatabaseProbe {
  // Each one runs a real query and rejects when the database does not answer it.
  ping(): Promise<void>;
  keepAlive(): Promise<void>;
}
