# Decisions

Numbered, never renumbered. One that changes gets a new entry that names the old one.

**D1. `src/api.ts` mounts the modules; `src/index.ts` gives it the real dependencies.** (2026-12-31) The contract is built from the same routes the Worker serves. `index.ts` imports `cloudflare:workers`, which plain Node cannot load, so the part both need is a file of its own. It is still one place: nothing else may import a module.

**D2. The database port gives a connection per piece of work.** (2026-12-31) `database.use((sql) => …)` opens one, runs the work and closes it. A Worker cannot share a socket between requests. With Hyperdrive or another route, the same shape holds and only the adapter changes.

**D3. postgres.js 4 as the client, with `PREPARED_STATEMENTS` to switch prepared statements off.** (2026-12-31) A pooler in transaction mode may not support them. It also has a build for Workers. Two things in its documentation matter for the production route, neither tried yet: Workers always check the certificate of the server, so a direct TCP connection to a server whose certificate is not signed by a public authority fails, while Hyperdrive connects for you; and Supavisor before 2.10 hangs with pipelined queries in transaction mode, where `max_pipeline: 1` is needed.

**D4. The database gets 3 seconds to connect and 3 to answer.** (2026-12-31) A database that accepts the connection and never speaks would otherwise hold `/health` for 30 seconds.

**D5. API errors are `{ "error": "<code>" }`.** (2026-12-31) The texts a person reads live in the catalogue of the web. `/health` keeps the shape of its own that was agreed with the web.

**D6. A room refuses a browser page whose origin is not allowed.** (2026-12-31) CORS does not apply to WebSockets, so the list of origins would not protect rooms. A client that sends no `Origin`, which is not a browser, gets in: who may enter each room is decided when sessions and share links exist.

**D7. Rooms take binary messages only, and close with 1003 whoever sends text.** (2026-12-31) The protocol to come is binary. Dropping text in silence would hide a mistake of the client.

**D8. The id of a diagram is a UUID, in lower case before it names a room.** (2026-12-31) Durable Objects are named letter by letter: the same id in upper case would be a second room for the same diagram.

**D9. Integration tests start the compiled Worker with `createTestHarness` of wrangler; the rest run inside workerd with `@cloudflare/vitest-plugin`.** (2026-12-31) A test inside workerd cannot switch a container off. From Node, the harness gives a real port, real WebSockets and the scheduled event, and the test can stop Postgres.

**D10. The tests have a Postgres of their own.** (2026-12-31) It is born empty on each run, which proves the migrations, and switching it off does not disturb the one of development.

**D11. Row security is on in every table, without policies.** (2026-12-31) Supabase can publish the `public` schema over HTTP. Only the API reads the tables, so that door stays shut. An integration test checks it on every table.

**D12. TypeScript 6, not 7.** (2026-12-31) `typescript-eslint` 8 supports versions below 6.1.

**D13. `ws` is pinned above what miniflare asks for.** (2026-12-31) The version it brings has three known denial-of-service flaws. It is a development tool only; drop the override when miniflare catches up.

**D14. Limits of a room: 1 MiB per message and 50 connections.** (2026-12-31) A change of a diagram takes from bytes to a few kilobytes, and the first synchronization of a large one stays well under 1 MiB; each message is sent as many times as there are people, so the limit also bounds what one of them can make the room send. 50 is far above the people who draw together and leaves space for repeated tabs. They live in `src/rooms/limits.ts`. The rate of messages comes with block B04.

**D15. A room closes with codes of its own: 4001 `message_too_big`, 4002 `room_full`.** (2026-12-31) The range 4000 to 4999 is for applications, and the web can tell them from the ones of the protocol. The full room accepts the connection and closes it at once, because a browser cannot read the answer of a refused upgrade. They are written in the contract, in the description of the route.

**D16. A wrong configuration answers `internal_error` on every route.** (2026-12-31) The log names the variable and nothing else. The daily query fails too, so the platform records it.
