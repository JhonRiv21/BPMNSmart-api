# Platform probe: notes by hand

`docs/platform-probe.md` is what the script wrote. This is what it does not say: what was seen in other runs or by looking, and what is only supposed.

## About the generated report

It comes from the third run. Its introduction was changed afterwards to point here, and nothing else. The script has changed since: it waits for the connections of an earlier run before it starts, and for 25 minutes instead of 15 for them to go.

That run began while 15 connections of the first one were still open, so its "16 before starting" is too high. What it says about how long connections take to go has to be read with the timeline below.

## The first run: Hyperdrive without a limit, over the session pooler

The same calls as in the report, fewer of each, and no `--origin-connection-limit`. Answered, in this order:

| What | Answered |
|---|---|
| First query, then 10 one by one, then 20 at once | 1 of 1, 10 of 10, 20 of 20 |
| Save and read 50 KB | 1 of 5 and 1 of 5 |
| Save and read 500 KB | 0 of 5 and 0 of 5 |
| Save and read 2048 KB | 3 of 5 and 0 of 5 |

After the 20 at once, 5 of 30 were answered. The rest failed with `PostgresError XX000`, whose message the probe did not show then.

The second run, a few minutes later, could not even create its configuration: `EMAXCONNSESSION`, "max clients are limited to pool_size: 15". Postgres showed 15 connections of the first run, idle. That the first run failed for the same reason is a conclusion from that message, and not something its log says. With a limit of 10, in the report, nothing failed.

## How long connections outlive their configuration

Seen by hand, with `npm run platform:probe -- --connections`:

- **Session pooler, first run.** The 15 were last used at 00:47 UTC and their configuration was deleted shortly after. Looking every 30 seconds, they were released between 01:07:00 and 01:08: **about 20 minutes**. One observation.
- **Direct connection, third run.** 21 connections 15 minutes after deleting it. They were not all its own: 1 is of Supabase and 10 had been there since the configuration before it, which leaves 10. They were not followed to the end. When it was looked at once the run was over, none was left. So: **more than 15 minutes, and the rest unknown**.
- **Transaction pooler, third run.** No figure: the old ones were going at the same time.

Places in Postgres, counted on the same project with nothing of ours running: 57 for ordinary users, 4 of them taken by Supabase itself. That leaves **53**.

## What is supposed

- Workers refuse the plain TCP connection because Supabase signs its certificate itself. The report only shows `TLS_HANDSHAKE_FAILED`, 6 of 6; the cause is what the documentation of Cloudflare describes.
- Hyperdrive over the transaction pooler times out because of pipelined queries (D3). Not tried without them.
- Deploying the API again keeps the same configuration of Hyperdrive, and therefore its connections. Not measured.

## What the script itself does not check

To count connections it goes from Node to the hosted database, encrypted and **without checking its certificate** (`scripts/lib/connections.mjs`): Supabase only gives that certificate in its dashboard. Whoever could put themselves in between would see the password. Run it from a network you trust.
