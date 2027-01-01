# Problems

What got in the way, so nobody trips on it twice.

- **`supabase start` starts Kong even with the API switched off**, on port 54321 unless the configuration gives another, which another project may hold. Now the API is on, with a port of ours.
- **A run of the tests that takes minutes may be downloading images.** If Docker lost the one of Postgres (3 GB), it comes again; `logs/integration/supabase.log` shows it.
- **Auth and the Data API keep dead connections after Postgres restarts**, and answer 500 or 503 for a while. The tests that come after one that switches it off wait in `onceItIsBack`.
- **Hono answers a body that is not JSON by throwing**, and our error handler took it for a failure of ours: a 500. `src/platform/http/app.ts` tells them apart.
- **The Supabase CLI publishes Postgres on every network interface**, with a password everyone knows. `scripts/lib/stack.mjs` creates a Docker network tied to 127.0.0.1 and passes it with `--network-id`. Starting the database by hand skips that.
- **The runtime does not answer the close of a hibernating WebSocket**, whatever the compatibility date. Without `webSocketClose` in the room, whoever leaves waits for a timeout.
- **`pg_stat_statements` groups queries by structure, not by text**: `select 1 as a` and `select 1 as b` are the same one, under the text of the first that ran.
- **Durable Object ids outlive `reset()` within a test file.** A test that checks that no room was created goes in its own file.
- **Hono's CORS middleware must not touch a 101 response**: rebuilding it drops the socket. `src/platform/http/app.ts` skips it for upgrades.
- **Two copies of the repo shared the local database, and one deleted the data of the other.** The volume was named the same for both, and `dev:down -- --wipe` run in a copy took it. Now `BPMNSMART_STACK` names the stack, each copy notes the volumes it created in `logs/dev/volumes.json`, and `--wipe` refuses any other. If `logs/` is deleted, or the folder moves, the copy stops recognising its own: check the name and delete it with `docker volume rm`.
- **The ports of `dev:up` are fixed**, so only one copy of the repo on a machine can have its environment up. The tests and `stack:up` take free ports and a stack of their own, and do not have that limit.
- **An incomplete WebSocket handshake cannot be told apart from inside the Worker.** Locally, the runtime puts a proxy in front that makes the handshake again, complete: the Worker sees a good one, enters the room, and the proxy then answers 400 or 426 in plain text to a client that sent `Upgrade: websocket` without a key or a version. The room is left without connections and stores nothing. To be looked at again on Cloudflare.
- **The runtime removes the `Upgrade` header from an answer**, so our 426 cannot carry it.
- **A WebSocket message above 32 MiB is closed by the runtime with 1009**, about 10 seconds later, before the room sees it.
- **npm cannot say what to do about a wrong Node.** With `engine-strict` its error only lists versions, and `ignore-scripts` leaves no place for ours. So `npm ci` warns and goes on, and `scripts/lib/node-version.mjs` stops every command with the way out.
- **Cloudflare hides from its log whatever looks like a long identifier in an address**, a UUID included. The platform probe numbers its requests `c1`, `c2`…
- **A deleted Hyperdrive configuration keeps its connections to Postgres for a while**: about 20 minutes the one time it was followed to the end (`docs/platform-notes.md`). Over the session pooler of a free project, which has 15 places, creating another one meanwhile fails with `EMAXCONNSESSION`. `npm run platform:probe -- --connections` counts them.
- **Yjs keeps aside, without telling, a change that depends on another that has not arrived**: no `update` event. Whoever only writes what the event brings loses it. And it changes what is pending inside the same object, so the bytes have to be compared, not the object. `src/rooms/room-document.ts` looks at both.
- **A Yjs document may grow by more than the change weighs**: taking one letter out of a long text cuts it in three. Adding up the bytes of the changes says less than the truth.
- **Yjs reads whatever starts with two zeros as an empty document**, without complaining about the rest.
- **Locally, a socket that can hibernate and whose client never sent anything closes late.** Some 10 seconds, and a Worker of twenty lines does it too. On Cloudflare it took 138 ms, the one time it was measured (`docs/platform-rooms.md`).
- **`applyUpdate` of Yjs may fail half way**, with part of the change already in the document. After an error the document is read again from the storage.
- **The tests cannot take the memory of a room away while it has a write pending**: `evictDurableObject` waits for the timer.
- **`wrangler hyperdrive create` only takes the address of the database as an argument**, so while the platform probe runs it, other programs of the same machine can see it in the list of processes. It is never printed or logged.
- **`POST /diagrams` with the `id` of someone else's diagram answers 404, and with a free one, 201.** Whoever already holds a UUID can learn that it is taken, and nothing else. It was asked for that way: the alternative is to change the id the client chose.
- **`CONNECT` gets a 500 in plain text from the runtime**, before the Worker. It carries no detail.
- **`postgres` is not a superuser in the Supabase image.** To change a setting of the server, a test uses `supabase_admin` inside its own container.

## What the harness does not stop

The rules, the guard and the hooks are there for slips, not for someone who means to get around them.

- The stop hook believes `logs/gate-last.json`: a session that writes that file by hand is let out.
- The rules of `scripts/lint-findings.mjs` look at each expression where it is. A value that goes through a variable first (`const who = person.email`) gets past them.
- F-007 only sees that a query names `owner_id = ${…}`, not that the value is the right one. The test of H20-07 goes over every route of the contract as another user, and does.
- The guard reads the command as text. A script that reads `.dev.vars`, or a list of containers that starts with one of ours, gets past it.
- An alias of git (`git config alias.c commit`, then `git c -n`) hides the command from the guard.
- Without the private folder of the stories, as in CI, nothing notices that `progress/scenarios.json` was edited.
