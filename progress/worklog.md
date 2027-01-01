# Work log

Short. What was done, what did not work, what is next. Newest at the end.

## B00 · Harness and skeleton (2026-12-31)

- Built: harness (gate, rules, guards, hooks), `/health` over a real query, rooms that relay binary messages with hibernation, first migration, daily query, contract.
- Scenarios: H00-02 (the part of the API), H00-04, H00-05.
- CPU of `/health`, measured as CPU time of the local workerd process over three rounds of 1,000 requests: 4.2 to 5.0 ms each, of which 2.1 to 2.9 are what an unknown route costs. It includes the instrumentation of `wrangler dev`, so it is an upper bound, and says nothing of a cold start. To be measured again on Cloudflare.
- Did not work: `supabase start`, text-only differences in `pg_stat_statements` (see `docs/problems.md`).
- Next: B01. Before it closes, try the real route from a Worker to Supabase (D3).

## B00 · Round 2, after the audit (2026-12-31)

- Fixed: tests that guarded nothing (prepared statements, what counts as unavailable), guard against shortened options and against touching the hooks, wrong configuration, Supabase keys in the search for secrets, limits of the room, 405, boundaries, free ports for the tests.
- Could not: an incomplete handshake answered in JSON, and the `Upgrade` header of the 426. Both belong to the runtime (`docs/problems.md`).
- Next: B01.

## B00 · Leftovers of the final verification (2026-12-31)

- Each copy of the repo can have its own local stack, and `--wipe` only deletes what the copy created. The 405 is tested on the real API; 405, 500 and the close 1009 are in the contract.
- Next: B01, once B00 is on `main`.

## B01 · Session and diagrams (2026-12-31)

- H19-05, H19-06 and the scenarios of H20 that belong to the API are built, with a local Supabase that has Auth.
- The platform probe is written and rehearsed locally. It has not run on Cloudflare: it needs `.env.platform` and `wrangler login`, which are the owner's.
- Measured locally, saving or reading 2 MiB takes some 70 to 85 ms of CPU, and the free plan gives 10. To be measured on Cloudflare before deciding anything.
- Next: run the probe, write the production route in `docs/decisions.md`, audit.
- The probe ran on Cloudflare: the production route is proposed in D26 and the CPU of large diagrams is open in D27. Nothing was left behind.
- The findings of the audit are fixed.

## B01 · Leftovers of the final verification (2026-12-31)

- D24, D26 and D27 are decided. Anonymous sessions are refused, titles are one line with something visible, and the contract no longer counts a title in a way the API does not.
- The probe only says that something is gone after asking Cloudflare. What wrangler prints is checked with the real one against a Cloudflare made up by the test.
- Not tried: `verify-full` with the certificate of the project, and the API itself on Cloudflare.
- Next: B02.

## B02 · The room keeps the document (2026-12-31)

- Built: tickets, the document in the room, batches, saving to Postgres with alarms and retries, one way to the content, deletion. The scenarios of H22 that belong to the API.
- Objected before building, and agreed: the time awake is the limit of the free plan (D30), the ticket in the subprotocol with the logs of Cloudflare off (D28), `PUT` joins (D29), a change that is too large closes its connection (D33).
- Breaking the code on purpose showed two tests missing: that "safe" is said only after writing, and that a change that fails half way leaves nothing. Both are there now.
- Measured on Cloudflare what it costs a room to wake up: up to 396 ms with 2 MB, and nothing cut off (D34).
- The audit found that small deletions in a long text took a document over its limit, and that it could never be saved again (D35, D36, D37). Also: contents from before that are not Yjs (D38), limits on saving through the API and coming in (D31), and the owner checked again inside the room (F-008).
- Looking for cases at random showed another one: of two changes in a row that arrived before the one they depend on, the second was confirmed and not kept. Fixed.
- The last check found that changes waiting for another that never comes could fill a diagram (D39). The protocol is also in a file for programs (D40).
- Next: the editor of the web against this room.
