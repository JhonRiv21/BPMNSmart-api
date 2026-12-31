# BPMNSmart API

API of BPMNSmart, an open-source BPMN 2.0 editor for the browser with real-time collaboration.

A Cloudflare Worker written in TypeScript with [Hono](https://hono.dev), one Durable Object per diagram for the real-time room, and Postgres on Supabase. The editor itself is in `bpmnsmart-web`.

**Status:** skeleton. It answers its health, relays messages between the people in a room and keeps the database active. Accounts, diagrams, share links and versions come next.

## Run it

You need Node 24 and Docker.

```sh
npm ci
npm run dev:up      # API on http://127.0.0.1:4920, with its own local Postgres
npm run dev:down    # switches both off; the data stays
```

| Route | What it does |
|---|---|
| `GET /health` | `200 {"status":"ok"}` when the database answers a real query; `503 {"status":"unavailable","component":"database"}` when it does not |
| `GET /rooms/{diagramId}` | WebSocket. Each binary message reaches everyone else in the room of that diagram |

The full contract is [docs/openapi/api.openapi.json](docs/openapi/api.openapi.json).

## Work on it

`npm run gate` runs every check: format, lint, module boundaries, types, contract, tests inside workerd, integration against a real Postgres and a search for secrets. [CLAUDE.md](CLAUDE.md) has the structure and the rules; [docs/decisions.md](docs/decisions.md), the reasons.

## License

[MIT](LICENSE).
