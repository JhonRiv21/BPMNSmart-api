// A throwaway Worker that scripts/platform-probe.mjs deploys, measures and deletes. It uses the same adapters as the
// API, so that what it measures is what the API would cost. Every request carries the secret of that run.
import { createJwksVerifier } from "../src/modules/auth/infrastructure/jwks-verifier.ts";
import type { Env as ApiEnv } from "../src/platform/config/env.ts";
import type { Database } from "../src/platform/db/database.ts";
import { createPostgresDatabase } from "../src/platform/db/postgres-database.ts";
import { describeError } from "../src/platform/logger/logger.ts";
import { DiagramRoom } from "../src/rooms/diagram-room.ts";
import { createDoor } from "../src/rooms/door.ts";
import type { RoomContents } from "../src/rooms/ports.ts";

interface Env {
  ROOMS: DurableObjectNamespace<ProbeRoom>;
  HYPERDRIVE_SESSION?: Hyperdrive;
  HYPERDRIVE_DIRECT?: Hyperdrive;
  HYPERDRIVE_TRANSACTION?: Hyperdrive;
  POOLER_URL?: string;
  PROBE_SECRET: string;
  JWKS: string;
}

// The room of the API, without a database behind. It also says which life of the object is answering, which changes when
// it has hibernated, and writes in the log what each event found.
export class ProbeRoom extends DiagramRoom {
  protected override readonly contents: RoomContents = {
    read: () => Promise.resolve(null),
    save: () => Promise.resolve(new Date()),
    remove: () => Promise.resolve(true),
  };
  readonly #life = crypto.randomUUID();
  #isFresh = true;

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env as unknown as ApiEnv);
  }

  override webSocketMessage(sender: WebSocket, message: string | ArrayBuffer): void {
    const isLong = typeof message !== "string" && message.byteLength > 1000;
    const asksForAll = typeof message !== "string" && message.byteLength === 4;
    this.#note(isLong ? "whole" : asksForAll ? "asked" : "change");
    if (message === "who") sender.send(this.#life);
    else if (message === "close") for (const socket of this.ctx.getWebSockets()) socket.close(4008, "probe");
    else super.webSocketMessage(sender, message);
  }

  override async fetch(request: Request): Promise<Response> {
    this.#note("enter");
    return super.fetch(request);
  }

  override async alarm(): Promise<void> {
    this.#note("alarm");
    await super.alarm();
  }

  #note(kind: string): void {
    console.log(`probe ${this.ctx.id.name} ${kind} ${this.#isFresh ? "asleep" : "awake"}`);
    this.#isFresh = false;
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

function routeOf(name: string, env: Env): Route | undefined {
  const through = (hyperdrive: Hyperdrive | undefined, preparedStatements: boolean) =>
    hyperdrive && overPostgres(createPostgresDatabase({ url: hyperdrive.connectionString, preparedStatements }));
  if (name === "session") return through(env.HYPERDRIVE_SESSION, true);
  if (name === "direct") return through(env.HYPERDRIVE_DIRECT, true);
  // The pooler in that mode does not take them.
  if (name === "transaction") return through(env.HYPERDRIVE_TRANSACTION, false);
  if (name === "pooler" && env.POOLER_URL)
    return overPostgres(createPostgresDatabase({ url: env.POOLER_URL, preparedStatements: false }));
  return undefined;
}

let verifier: ReturnType<typeof createJwksVerifier> | undefined;

async function answer(request: Request, env: Env): Promise<Response> {
  const { pathname, searchParams } = new URL(request.url);
  const [, name = "", operation = ""] = pathname.split("/");
  const size = Number(searchParams.get("size") ?? 0);
  if (name === "nothing") return Response.json({ ok: true });
  if (name === "room")
    return createDoor(env.ROOMS).enter({
      diagramId: operation,
      ownerId: operation,
      userId: operation,
      ticketId: crypto.randomUUID(),
      permission: "edit",
      expiresAt: Date.now() + 60_000,
    });
  if (name === "token") {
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
      // Its class and its code: the message of a driver names hosts and users. The pooler uses one code for everything,
      // so the case that matters here is told apart.
      const full = error instanceof Error && /max ?clients/i.test(error.message);
      return Response.json(
        { ok: false, error: { ...describeError(error), ...(full ? { errorCode: "POOLER_FULL" } : {}) } },
        { status: 500 },
      );
    }
  },
} satisfies ExportedHandler<Env>;
