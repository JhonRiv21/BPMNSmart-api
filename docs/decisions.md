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

**D17. Every route asks for a session unless `PUBLIC_ROUTES` names it.** (2026-12-31) The check is one middleware over the whole API, not something each route has to remember. `openapi:check` also makes each route say so in the contract.

**D18. `jose` checks the sessions.** (2026-12-31) It has no dependencies, uses the cryptography of the runtime and already does what is easy to get wrong: it caches the keys, asks again when it sees a new one, and not more than once every 30 seconds. Only ES256 is taken. A session that was closed is still good until it expires, an hour by default: checking each one with Supabase would cost a call per request.

**D19. A wrong token is a 401 without a reason; an issuer or a database that does not answer is a 503.** (2026-12-31) With a 401, an outage of Supabase Auth would tell the web that every session has ended. The keys already in memory keep working meanwhile.

**D20. The tables live in the schema `bpmnsmart`, which the Data API does not expose.** (2026-12-31) It completes D11: even if someone exposed it, `anon` and `authenticated` have no permission on it, and there are no policies. A test asks the Data API for them and gets nothing.

**D21. The content is in a table of its own, as `bytea`.** (2026-12-31) Listing never loads it, and the room will write it without touching the rest. Deleting the diagram deletes it, by foreign key.

**D22. `owner_id` is the `sub` of the session and references no table.** (2026-12-31) Pointing at `auth.users` would tie our tables to the inside of Supabase. The price: deleting an account there does not delete its diagrams, which has to be done when deleting an account becomes a story.

**D23. Creating a diagram is a transaction that holds a lock per user.** (2026-12-31) Without it, two creations at once count 199 and both go in. It is the only operation that takes more than one statement.

**D24. Sessions without an account are refused by the API.** (2026-12-31) Supabase can give anonymous sessions, whose token is as good as any other and says `is_anonymous: true`. Taken as one more user, each would have its 200 diagrams, and nobody could ever come back to them. They are off in a new project and have to stay off in the real one; the verifier refuses them as well, with the same 401 as any other bad session, because a switch in a dashboard can be flipped without anyone here noticing. To start without an account, a person already has the draft in their browser.

**D25. A title is stored in NFC and counted in code points.** (2026-12-31) It is how Postgres counts, so both sides agree. An emoji made of several counts as several: telling them apart needs tables that change every year. It has to show something and cannot change the direction of the text around it, because share links will put it before other people.

**D26. In production, Hyperdrive over the direct connection of Supabase, limited to 10 connections.** (2026-12-31) The figures are in `docs/platform-probe.md`, and the ones marked † in `docs/platform-notes.md`:

| Way | Answered | One query, median |
|---|---|---|
| Hyperdrive → direct connection | 181 of 181, up to 50 at once | 107 ms |
| Hyperdrive → session pooler, limited to 10 | 181 of 181, up to 50 at once | 107 ms |
| Hyperdrive → session pooler, without a limit † | 5 of 30 after 20 at once | 118.5 ms before that |
| Hyperdrive → transaction pooler, without prepared statements | 0 of 31, `QUERY_TIMEOUT` | — |
| TCP → transaction pooler | 0 of 6, `TLS_HANDSHAKE_FAILED` | — |

The first two cost the same. What tells them apart is what happens when a configuration is replaced, because the old one keeps its connections: about 20 minutes on the session pooler †, and more than 15 on the direct connection †, where the end was not seen. The direct connection does **not** avoid that; it has more room for it:

| | Places | Limit of 10 | Limit of 5, the least Hyperdrive takes |
|---|---|---|---|
| Session pooler | 15 | not even one replacement: 20 | 2 replacements in a row: 15 |
| Direct connection | 53 free of 57 † | 4 replacements in a row: 50 | 9 replacements in a row: 50 |

"In a row" is within the time the old ones take to go, counting 20 minutes. Past that, queries fail until they do. So the limit is 10, and the configuration is created once and kept: no deployment creates another. If it ever has to be replaced often, for instance once per preview, the limit goes down to 5. The limit of Hyperdrive is a soft one according to its documentation, so these are not exact.

The direct address is IPv6 only on the free plan, according to Supabase, and Hyperdrive reached it. It is also the one the documentation of Cloudflare asks for. Only the address and its binding change; prepared statements stay on.

For the deployment: give Hyperdrive the certificate of the project and ask for `verify-full`. Not tried yet. The probe did not ask for any check.

**D27. The limit of a diagram stays at 2 MiB, although a large one goes over the 10 ms of CPU of the free plan.** (2026-12-31) To be looked at again in B02, when the room saves and it is known how much a real diagram takes. By the direct connection, from `docs/platform-probe.md`, as median / worst:

| Size | Save, ms of CPU | Read, ms of CPU |
|---|---|---|
| 50 KB | 5 / 7 | 4 / 10 |
| 500 KB | 10 / 16 | 13 / 30 |
| 2048 KB | 32 / 53 | 45.5 / 64 |

Checking the session is 0 / 3. Cloudflare logged 314 of the 419 requests, and none of those was cut off; its documentation tolerates going over from time to time, and not as a habit. Where the time goes was not measured. The supposition is that it goes in turning the bytes into text for Postgres and back.

**D28. A room is entered with a ticket that travels in the subprotocol of the WebSocket.** (2026-12-31) A browser cannot send `Authorization` there. In the first message it could not be checked before waking the object; in the address it would stay in logs and in the history. The API signs it with a secret of its own, for one diagram, one person and 60 seconds, and the room takes it once. The Worker checks it before touching the object. Two secrets are accepted at once, so that one can be changed. It replaces what D6 left open. Known limit: Cloudflare does not hide that header. The log it writes for each request is off, which is a setting of `wrangler.jsonc` and not something a test can see on Cloudflare; whoever follows the live log of the account can still see one.

**D29. The content of a diagram has one owner: its room.** (2026-12-31) `GET`, `PUT` and `DELETE` go through it even when nobody is inside, so there is no second way to race with. It brings the content from Postgres the first time, and from then on its own storage is ahead. What `PUT` brings is joined as one more change, and so has to be a Yjs document: it no longer replaces. The price is that each of those requests may wake an object. Deleting goes to Postgres first and then empties the room; if the object dies in between, its next save finds no diagram and finishes the work.

**D30. What the free plan runs out of first is the time rooms are awake.** (2026-12-31) It gives 13,000 GB-s a day to the whole account, and an object counts as 128 MB: **28 hours of awake rooms a day, all of them together.** A room falls asleep 10 seconds after the last thing that happens in it. Measured locally over 6 minutes, with the sockets open all along:

| Somebody… | Changes | Awake | Hours a day the plan gives |
|---|---|---|---|
| draws without stopping, a change every 2 to 8 seconds | 68 | 100 % | 28 |
| draws and thinks, some 5 changes and a pause of 15 to 60 seconds | 35 | 59 % | 48 |
| only looks | 0 | 3 %, the 10 seconds after coming in | not the limit |
| only looks, with the renewals of `Awareness` of y-protocols | 0 | 67 % | 42 |

Hours of one diagram, whoever is in it: two people in the same room cost as much as one. They come from a made-up rhythm and from the local runtime; the real figure is in the dashboard of Cloudflare. So nothing in a room waits in memory for more than 2 seconds, what has to happen later is an alarm, awareness touches no storage, and `ping` is answered without waking it. Past the limit, Cloudflare refuses to start objects until midnight UTC: nobody could open a diagram of theirs.

**D31. Written rows are not the limit for whoever draws, with these intervals.** (2027-01-01) Counting each call to the storage, a room where somebody draws without a pause writes **43 rows a minute**: some 31 batches, and the rest are alarms and what there is to save. The 28 hours of D30 would take 73,000 of the 100,000 rows of a day, which leaves 27 %. Each batch is one row that is written again, with what changed since the last whole copy; over 64 KB, the whole is written. The batches are never closer than 2 seconds, whatever asks for them, except when the last one leaves. That a row of the key-value interface counts as one is what the documentation says, and was not measured.

What is not spaced is counted, for each room and minute: **12 saves through the API**, of 3 or 4 rows each, and **60 entries**, of one. A day has 69 rows for each minute, so saving in a loop through one diagram cannot spend them alone. Entries and drawing on top of it, kept up for 11 hours, would; and so would somebody with several diagrams. Limits for each person are for block B04. **For block B03**: the entries are counted for the whole room, so a guest with a link could spend the 60 and leave the owner out. With tickets for guests, they have to be counted for each person or each link.

**D32. "Safe" means written in the storage of the room, and the room says so by counting.** (2026-12-31) It tells each connection how many of its changes are written. Messages arrive in order, so the count is enough, and it also covers deletions, which a Yjs state vector does not show. If the object loses its memory with changes nobody was told were safe, it closes those connections with 4006 and the synchronization brings them again.

**D33. A change that takes the document over 2 MiB closes the connection that sent it, with 4003.** (2026-12-31) Refusing only the change would not do: in Yjs, the next ones of that person depend on it. A message may now weigh as much as a whole document, which changes the 1 MiB of D14: a large draft arrives at once.

**D34. The document is worked on in the room, and not in the Worker, also because of the CPU.** (2026-12-31) The free plan gives a Worker 10 ms for each request, and the documentation does not say clearly which limit an object has there. Measured on Cloudflare (`docs/platform-rooms.md`): waking up with a document of 2 MB takes some 150 ms, saving it some 210 and up to 396, and nothing was cut off in the 66 events of the last run nor in the 65 of the one before. So the 10 ms do not apply to the room. With 500 KB it is some 50 ms, and with the room awake a change costs 1 to 7. Not measured: that run had no database behind, so sending the content to Postgres comes on top, and neither was what the Worker spends on passing on a `GET` or a `PUT` of 2 MB.

**D35. What a document weighs is never said to be less than it is.** (2027-01-01) Adding up the bytes of the changes fell short: taking one letter out of a long text cuts it in three, and each piece needs a head of its own. The room confirmed changes that Postgres would never take. Now each change counts for its bytes plus the most its cuts can take, and when that sum reaches the limit the document is encoded to know the truth. Far from the limit nothing is measured; close to it, some tens of milliseconds for a few changes, or for each one at the very edge. Random documents in the tests look for a case that breaks it.

**D36. There is room between the limit of a document and the one of the table.** (2027-01-01) The room applies the 2 MiB, and the table takes 4. With the same figure in both, a few bytes of difference leave a diagram that cannot be saved. A value of the storage of a room may weigh 8 MB, key included, in objects with SQLite (looked up on 2027-01-01: https://developers.cloudflare.com/durable-objects/platform/limits/), so the document is not split. One that is already over 2 MiB goes on being saved, and only takes what makes it smaller or only deletes: taking out something small may weigh more than what it frees, and whoever is cleaning up should not be thrown out for it. The migration goes before the code.

**D37. A database that refuses is not one that does not answer.** (2027-01-01) When Postgres says that it does not take the document, insisting gives the same answer and wakes the room for nothing. The room keeps it, says so with 101 and a 2, and tries again after the next change. `PUT` answers 422.

**D38. What is saved and is not a Yjs document is not opened and not copied.** (2027-01-01) Until B01 `PUT` took any bytes. Reading them answers 409 `content_unreadable`, a connection is closed with 4009, and it stays in Postgres as it was until a `PUT` of a good document replaces it, or the diagram is deleted.

**D39. What waits for a change that is missing is not part of the document.** (2027-01-01) Yjs keeps it aside, where nobody sees it or can delete it, and it used to count: somebody with a made-up client could fill a diagram with it, and the only way out was to delete the diagram. Now the room writes it, because it told its sender that it was safe, but it does not count for the 2 MiB, it does not go to Postgres or to anybody until what it waits for arrives, and there are limits: 64 KiB, and an hour since the last one that started to wait. Forgetting it breaks "safe" for that change alone, which without the other is of no use; whoever has both sends both when they come back.

**D40. The numbers of the protocol of a room are in one place, and the web copies them.** (2027-01-01) `src/rooms/protocol.ts` and `src/rooms/limits.ts` are what the room uses, `docs/room-protocol.json` is made from them, and the gate fails when it is not up to date or the document in words says something else.
