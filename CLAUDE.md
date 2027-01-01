# BPMNSmart · API

BPMNSmart is an open-source BPMN 2.0 editor for the browser where several people work on the same diagram at once, without installing anything and without an account to start. This repo is its API: a Cloudflare Worker with the REST routes, one real-time room per diagram (a Durable Object) and Postgres on Supabase. The canvas, the model and the BPMN files live in `bpmnsmart-web`, which talks to this one only over HTTP and WebSocket, through the contract in `docs/openapi/api.openapi.json`.

The repo is public. Everything in it is in English: code, comments, tests, docs and commit messages. The titles of the scenarios are in Spanish because the user stories are. API errors are codes, never text: the web turns them into words.

**Before anything: Node 24.** Run `fnm use` or `nvm use` in this folder; they read `.node-version`. With an older one `npm ci` only warns, and every command stops and says so.

## What done means

A block is done when `npm run gate` is green after the last change and `progress/worklog.md` says what was done. Approving scenarios is not the builder's job.

## Where things are

| What | Where |
|---|---|
| What is left to build | `npm run progress` |
| Task of the current block, user stories, plan | `../bpmnsmart-harness/` (private folder, in Spanish; absent in a clean clone) |
| What was done, what did not work, what is next | `progress/worklog.md` |
| Scenarios marked as built | `progress/built.json` |
| Decisions and their reasons | `docs/decisions.md` |
| What a client and a room say to each other: part of the contract | `docs/room-protocol.md`, and for programs `docs/room-protocol.json` |
| What got in the way | `docs/problems.md` |
| One name per concept: check it before naming anything | `docs/glossary.md` |

## Commands

They need Docker. In a new clone, `npm ci` first; `npm run dev:up` also enables the git hooks, and `npm run hooks:install` does only that. The commands print little, keep the detail under `logs/`, write each error on a line that starts with `ERROR` and say how long they took.

- `npm run dev:up`: database with its migrations and the API on http://127.0.0.1:4920. `npm run dev:down` switches off only what is ours; with `-- --wipe` it also deletes the local data, if this copy of the repo created it.
- A second copy of the repo on the same machine: `export BPMNSMART_STACK=bpmnsmart-api-<name>` before `npm run dev:up` and `npm run dev:down`, or it works on the data of the first.
- For the tests of another repo, such as the web: `npm run -s stack:up -- --name <name> --web-origin <origin>` brings up the real API over a Supabase of its own, born empty, on free ports. It prints one line of JSON (`apiUrl`, `supabaseUrl`, `publishableKey`), which also stays in `logs/stacks/<name>/stack.json`; errors go to the error output. `npm run stack:down -- --name <name>` removes it with its data. `npm run stack:seed -- --name <name> --owner <user id> --diagrams <n>` gives somebody diagrams. Several live together, and none touches the one of `npm run dev:up`.
- `npm run gate:quick`: all that needs no container. Under 2 minutes.
- `npm run gate`: everything. Under 10 minutes.
- `npm run openapi:generate`: after changing a route or a number of the protocol of a room. It writes the two files the web copies. `npm run openapi:check` compares.
- `npm run scenarios:sync`: after the stories change. `npm run scenarios:check` compares.
- `npm run platform:probe`: **the owner runs it or asks for it**. It deploys a Worker of its own on Cloudflare, measures the ways to Supabase, deletes everything and leaves its report in `docs/`. With `-- --rooms` it only measures what it costs a room to wake up, without a database. With `-- --local` it rehearses against `dev:up`, without an account. Nobody but its owner opens `.env.platform`.
- On their own: `npm run typecheck`, `npm run lint`, `npm test`, `npm run test:integration`, `npm run build`. `npm run format` fixes the format.

Ports: API 4920, local Postgres 4930, local Supabase (Auth and Data API) 4932. To get a session locally, sign up with an email and a password at `/auth/v1/signup` with the publishable key that `dev:up` prints. The tests take free ones on each run, so two copies of the repo can run the gate at once. The web uses 4910 and 4911.

## Structure

```
src/index.ts           entry of the Worker: hands the real dependencies over
src/api.ts             mounts the modules on those dependencies; also used to build the contract
src/platform/          cross-cutting, no business logic: config, db, http, logger
src/modules/<m>/       domain · application · ports · infrastructure · http + <m>.module.ts
src/rooms/             the Durable Object, its routes, its tickets and the only door to it
probe/                 the throwaway Worker of `platform:probe`
supabase/migrations/   SQL, one file per change, never edited once merged
test/                  harness: boundaries, rules, guards, gate; test/git-hooks; test/integration
```

Tests of the code sit next to it, in `test/` folders, and run inside workerd without a database.

## Rules, with their reason

1. **A module never imports another.** It asks for what it needs through a port of its own and `src/api.ts` connects them, so one can change or go without touching the rest. `depcruise`, inside the lint, checks it.
2. **Only `src/platform/db` knows the Postgres client.** The production route from a Worker to Supabase is not decided, and changing it must touch one adapter.
3. **SQL only in the `sql` template of the port**, where every value travels as a parameter.
4. **A table is named only in `infrastructure/` of its module**, listed in `TABLE_OWNERS` of `scripts/lint-findings.mjs`. Who may see a diagram is decided in one place.
5. **A query on diagrams names the owner in the SQL**, and what belongs to someone else is a 404. Lint rule F-007 and the test of H20-07 check it.
6. **Every route asks for a session** unless `PUBLIC_ROUTES` in `src/api.ts` names it. Spread `...privateRoute` and `...privateResponses()` in its declaration, and take the user with `userOf(c)`.
7. **No error leaves with its detail.** Answers carry one of our codes; the log carries the class and the code of the error, through `describeError`.
8. **The log never carries an email, a name, the content of a diagram or a token.** Log the id.
9. **Every route is declared with its schema.** The contract comes from there and the web builds on it. Say so when it changes.
10. **A room sleeps whenever it can, and loses its memory when it does.** What has to survive is in its storage, which only `room-store.ts` touches (F-009), in batches. Later is an alarm, never a timer: the free plan gives 28 hours of awake rooms a day to everybody together (D30). Only `door.ts` reaches a room (F-008).
11. **10 ms of CPU per request** in the free plan. Mind what runs on every one.
12. **The test comes from the scenario, before the code**, and then gets checked by breaking what it guards. When a scenario is built, add its key to `progress/built.json` and at the start of the test's name, like `[H00-04]`: the gate fails unless such a test ran and passed. It cannot tell a good test from an empty one with the right name: the audit of each block does. No coverage target.
13. **A mistake that slipped through leaves a rule** in `scripts/lint-findings.mjs`, with its bad and good example.
14. **No secret enters the repo.** Local values go in `.dev.vars`, which `npm run dev:up` writes. A key that was found is rotated, always.
15. `progress/scenarios.json` and the contract are generated, never edited by hand.

Comments only where the code does not explain itself.

## Git

One branch per block, `bNN/<topic>`; local commits, one per story, **without a co-author line**. Push only when the owner asks, and each request covers that one push. History is not rewritten and no push is forced. `.claude/hooks/bash-guard.mjs` stops the commands that cannot be undone; it reads the command as text, so write files that mention them with the file tools.

## If you must stop before finishing

Write the reason in `progress/worklog.md`, on a new last line that starts with `PAUSA:`, in words. Without it, the stop hook asks for a green gate.
