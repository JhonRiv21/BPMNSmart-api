# Platform probe

What `npm run platform:probe` measured on Cloudflare (free plan) against a hosted Supabase project, on 2027-01-01. Generated: run it again instead of editing it. What was decided with it is in `docs/decisions.md`.

Each cell is the median and the worst; for the CPU, with how many requests it comes from, because the log does not bring them all. "Database" is the time the Worker waited for the query, connection included. "CPU" is what Cloudflare reported for the request (314 of 419 came in its log); the free plan allows 10 ms. Saving and reading send the bytes to the database and back without storing them.

| What | Answered | Database, ms | CPU, ms |
|---|---|---|---|
| Nothing: the cost of answering | 10 of 10 | — | 0 / 1 (10) |
| Checking a session | 10 of 10 | — | 0 / 3 (10) |
| Hyperdrive → session pooler: first query | 1 of 1 | 170 / 170 | 15 / 15 (1) |
| Hyperdrive → session pooler: next ones | 30 of 30 | 107 / 192 | 2 / 11 (9) |
| Hyperdrive → session pooler: 20 at once | 20 of 20 | 114.5 / 254 | 11 / 20 (9) |
| Hyperdrive → session pooler: 50 at once | 50 of 50 | 131.5 / 336 | 3 / 6 (28) |
| Hyperdrive → session pooler: save 50 KB | 10 of 10 | 318.5 / 334 | 3 / 5 (8) |
| Hyperdrive → session pooler: read 50 KB | 10 of 10 | 323.5 / 369 | 3.5 / 6 (8) |
| Hyperdrive → session pooler: save 500 KB | 10 of 10 | 620 / 703 | 8 / 12 (10) |
| Hyperdrive → session pooler: read 500 KB | 10 of 10 | 619.5 / 684 | 11 / 17 (10) |
| Hyperdrive → session pooler: save 2048 KB | 10 of 10 | 1138 / 1269 | 29 / 48 (10) |
| Hyperdrive → session pooler: read 2048 KB | 10 of 10 | 873.5 / 1047 | 38 / 48 (10) |
| Hyperdrive → session pooler: 20 at once again | 20 of 20 | 115.5 / 264 | 2 / 4 (20) |
| Hyperdrive → direct connection: first query | 1 of 1 | 174 / 174 | 4 / 4 (1) |
| Hyperdrive → direct connection: next ones | 30 of 30 | 107 / 188 | 2 / 4 (23) |
| Hyperdrive → direct connection: 20 at once | 20 of 20 | 118.5 / 283 | 3 / 5 (10) |
| Hyperdrive → direct connection: 50 at once | 50 of 50 | 136.5 / 391 | 2 / 4 (24) |
| Hyperdrive → direct connection: save 50 KB | 10 of 10 | 322 / 338 | 5 / 7 (9) |
| Hyperdrive → direct connection: read 50 KB | 10 of 10 | 315.5 / 336 | 4 / 10 (7) |
| Hyperdrive → direct connection: save 500 KB | 10 of 10 | 630 / 803 | 10 / 16 (10) |
| Hyperdrive → direct connection: read 500 KB | 10 of 10 | 619.5 / 667 | 13 / 30 (10) |
| Hyperdrive → direct connection: save 2048 KB | 10 of 10 | 1139.5 / 1281 | 32 / 53 (10) |
| Hyperdrive → direct connection: read 2048 KB | 10 of 10 | 883.5 / 1100 | 45.5 / 64 (10) |
| Hyperdrive → direct connection: 20 at once again | 20 of 20 | 112.5 / 233 | 3 / 6 (20) |
| Hyperdrive → transaction pooler, `prepare: false`: first query | 0 of 1 (DatabaseUnavailableError QUERY_TIMEOUT) | — | 10 / 10 (1) |
| Hyperdrive → transaction pooler, `prepare: false`: next ones | 0 of 30 (DatabaseUnavailableError QUERY_TIMEOUT) | — | 5 / 24 (30) |
| TCP → transaction pooler, `prepare: false`: first query | 0 of 1 (DatabaseUnavailableError TLS_HANDSHAKE_FAILED) | — | 4 / 4 (1) |
| TCP → transaction pooler, `prepare: false`: next ones | 0 of 5 (DatabaseUnavailableError TLS_HANDSHAKE_FAILED) | — | 3 / 3 (5) |

Every Hyperdrive configuration was limited to 10 connections to its origin.

## How long the connections take to go

Connections of our user that Postgres counted, 16 before starting.

> Written by hand, and only this note. This run began while 15 connections of an earlier one were still there, so "before starting" is too high and the first line below means nothing. Looking every 30 seconds, the 15 of that earlier run (session pooler) went some 20 minutes after their configuration was deleted. The ones of the direct connection were still there after 15 minutes and had gone when it was looked at again, some minutes later. In the end none was left. The script now waits before it starts.

- Hyperdrive → session pooler: 11 open while in use, 11 just after deleting it, back to 11 in 1 s.
- Hyperdrive → direct connection: 21 open while in use, 21 just after deleting it, still 21 after 15 minutes.
- Hyperdrive → transaction pooler, `prepare: false`: 21 open while in use, 21 just after deleting it, back to 9 in 146 s.

## Does a room hibernate on the free plan?

**Yes.** The object left memory and came back after 20 s of silence; both connections were still open and relaying.

## What it does not prove

- **Who is on the other side of the database.** Supabase signs the certificate of its pooler with an authority of its own. Hyperdrive was created without asking for a check, so it encrypts and trusts whoever answers. To check it, the certificate of the project goes to Cloudflare and the configuration asks for `verify-full`: https://developers.cloudflare.com/hyperdrive/configuration/tls-ssl-certificates-for-hyperdrive/. Plain TCP is always checked by Workers against the public authorities, and there is no way to add one.
- **A cold start in general.** "First query" is one sample.

## What was left behind

Nothing: the Worker and the Hyperdrive configurations were deleted, and nothing was written to the database.
