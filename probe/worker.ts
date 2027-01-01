// A throwaway Worker that scripts/platform-probe.mjs deploys, measures and deletes. It uses the same adapters as the
// API, so that what it measures is what the API would cost. Every request carries the secret of that run.
import { createJwksVerifier } from "../src/modules/auth/infrastructure/jwks-verifier.ts";
import type { Env as ApiEnv } from "../src/platform/config/env.ts";
import type { Database } from "../src/platform/db/database.ts";
import { createPostgresDatabase } from "../src/platform/db/postgres-database.ts";
import { describeError } from "../src/platform/logger/logger.ts";
import { DiagramRoom } from "../src/rooms/diagram-room.ts";

interface Env {
  ROOMS: DurableObjectNamespace<ProbeRoom>;
  HYPERDRIVE?: Hyperdrive;
  POOLER_URL?: string;
  DATA_API_URL?: string;
  DATA_API_KEY?: string;
  PROBE_SECRET: string;
  JWKS: string;
}

// The room of the API, which also says which life of the object is answering: it changes when it has hibernated.
export class ProbeRoom extends DiagramRoom {
  readonly #life = crypto.randomUUID();

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env as unknown as ApiEnv);
  }

  override webSocketMessage(sender: WebSocket, message: string | ArrayBuffer): void {
    if (message === "who") sender.send(this.#life);
    else super.webSocketMessage(sender, message);
  }
}

interface Route {
  ping(): Promise<unknown>;
  // The bytes go to the database and come back from it, and nothing is stored.
  save(content: Uint8Array): Promise<unknown>;
  read(size: number): Promise<Uint8Array>;
}

const overPostgres = (database: Database): Route => ({
  ping: () => database.use((sql) => sql`select 1 as probe`),
  save: (content) => database.use((sql) => sql`select octet_length(${content}::bytea) as probe`),
  read: async (size) => {
    const [row] = await database.use(
      (sql) => sql<{ content: Uint8Array }>`select decode(repeat('ab', ${size}::int), 'hex') as content`,
    );
    return row?.content ?? new Uint8Array();
  },
});

const hex = (bytes: Uint8Array) => Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString("hex");

const overDataApi = (url: string, key: string): Route => {
  const call = async (name: string, body: object): Promise<unknown> => {
    const response = await fetch(`${url}/rest/v1/rpc/${name}`, {
      method: "POST",
      headers: { apikey: key, "content-type": "application/json" },
      body: JSON.stringify(body),
    });
    if (!response.ok) throw Object.assign(new Error("Data API"), { code: `HTTP_${response.status}` });
    return response.json();
  };
  return {
    ping: () => call("bpmnsmart_probe_ping", {}),
    save: (content) => call("bpmnsmart_probe_save", { content: `\\x${hex(content)}` }),
    read: async (size) =>
      new Uint8Array(Buffer.from(String(await call("bpmnsmart_probe_read", { size })).slice(2), "hex")),
  };
};

function routeOf(name: string, env: Env): Route | undefined {
  if (name === "hyperdrive" && env.HYPERDRIVE)
    return overPostgres(createPostgresDatabase({ url: env.HYPERDRIVE.connectionString, preparedStatements: true }));
  if (name === "pooler" && env.POOLER_URL)
    return overPostgres(createPostgresDatabase({ url: env.POOLER_URL, preparedStatements: false }));
  if (name === "data-api" && env.DATA_API_URL && env.DATA_API_KEY)
    return overDataApi(env.DATA_API_URL, env.DATA_API_KEY);
  return undefined;
}

let verifier: ReturnType<typeof createJwksVerifier> | undefined;

async function answer(request: Request, env: Env): Promise<Response> {
  const { pathname, searchParams } = new URL(request.url);
  const [, name = "", operation = ""] = pathname.split("/");
  const size = Number(searchParams.get("size") ?? 0);
  if (name === "nothing") return Response.json({ ok: true });
  if (name === "room") return env.ROOMS.getByName(operation).fetch(request);
  if (name === "session") {
    verifier ??= createJwksVerifier({
      issuer: "https://issuer.invalid",
      audience: "probe",
      fetch: () => Promise.resolve(new Response(env.JWKS)),
    });
    const verdict = await verifier.verify(request.headers.get("x-session") ?? "");
    return Response.json({ ok: "userId" in verdict });
  }
  const route = routeOf(name, env);
  if (!route) return Response.json({ ok: false, error: { errorType: "NotConfigured" } }, { status: 404 });
  const started = Date.now();
  if (operation === "read") {
    const content = await route.read(size);
    return new Response(new Uint8Array(content), { headers: { "x-database-ms": String(Date.now() - started) } });
  }
  if (operation === "save") await route.save(new Uint8Array(await request.arrayBuffer()));
  else await route.ping();
  return Response.json({ ok: true, databaseMs: Date.now() - started });
}

export default {
  async fetch(request, env) {
    if (request.headers.get("x-probe-secret") !== env.PROBE_SECRET) return new Response(null, { status: 404 });
    try {
      return await answer(request, env);
    } catch (error) {
      // Its class and its code: the message of a driver names hosts and users.
      return Response.json({ ok: false, error: describeError(error) }, { status: 500 });
    }
  },
} satisfies ExportedHandler<Env>;
