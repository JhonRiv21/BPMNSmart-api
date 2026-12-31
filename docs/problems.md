# Problems

What got in the way, so nobody trips on it twice.

- **`supabase start` starts Kong even with the API switched off**, on port 54321, which another project may hold. `supabase db start` brings only Postgres.
- **The Supabase CLI publishes Postgres on every network interface**, with a password everyone knows. `scripts/lib/stack.mjs` creates a Docker network tied to 127.0.0.1 and passes it with `--network-id`. Starting the database by hand skips that.
- **The runtime does not answer the close of a hibernating WebSocket**, whatever the compatibility date. Without `webSocketClose` in the room, whoever leaves waits for a timeout.
- **`pg_stat_statements` groups queries by structure, not by text**: `select 1 as a` and `select 1 as b` are the same one, under the text of the first that ran.
- **Durable Object ids outlive `reset()` within a test file.** A test that checks that no room was created goes in its own file.
- **Hono's CORS middleware must not touch a 101 response**: rebuilding it drops the socket. `src/platform/http/app.ts` skips it for upgrades.
- **Ports are fixed**, so two copies of the repo on one machine cannot run `dev:up`, or the integration tests, at the same time.
- **CI has never run**: `.github/workflows/ci.yml` is waiting for the remote.
