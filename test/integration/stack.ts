import { execFileSync, spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import postgres from "postgres";
import { createTestHarness } from "wrangler";
import { documentWith, listen } from "../../src/rooms/test/yjs-client.ts";

const required = (name: `TEST_${"DATABASE_URL" | "DATABASE_CONTAINER" | "SUPABASE_URL" | "PUBLISHABLE_KEY"}`) => {
  const value = process.env[name];
  if (!value) throw new Error(`${name} is missing: run npm run test:integration`);
  return value;
};

export const databaseUrl = required("TEST_DATABASE_URL");
const container = required("TEST_DATABASE_CONTAINER");
export const supabaseUrl = required("TEST_SUPABASE_URL");
export const publishableKey = required("TEST_PUBLISHABLE_KEY");
export const WEB = "http://127.0.0.1:4910";

// The Worker as it is deployed: bundled from wrangler.jsonc and served by workerd over a real port.
export async function startWorker({ DATABASE_URL = databaseUrl, ...variables }: Record<string, string> = {}) {
  const server = createTestHarness({
    workers: [
      {
        configPath: "./wrangler.jsonc",
        secrets: { DATABASE_URL, ROOM_TICKET_SECRET: "only-for-the-tests-and-long-enough" },
        vars: {
          AUTH_ISSUER: `${supabaseUrl}/auth/v1`,
          AUTH_AUDIENCE: "authenticated",
          WEB_ORIGINS: `${WEB},http://127.0.0.1:4911`,
          PREPARED_STATEMENTS: "true",
          ...variables,
        },
      },
    ],
  });
  const { url } = await server.listen();
  return { server, url };
}

// Auth and the Data API keep dead connections for a while after a test switches the database off.
export async function onceItIsBack(ask: () => Promise<Response>): Promise<Response> {
  for (let attempt = 0; attempt < 100; attempt += 1) {
    const response = await ask();
    if (response.status < 500) return response;
    await response.body?.cancel();
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
  throw new Error("Supabase did not come back after the database was switched off");
}

export interface Person {
  id: string;
  email: string;
  token: string;
}

// Someone new in the local Supabase, with the session it gives them.
export async function signUp(): Promise<Person> {
  const email = `${crypto.randomUUID()}@example.com`;
  const response = await onceItIsBack(() =>
    fetch(`${supabaseUrl}/auth/v1/signup`, {
      method: "POST",
      headers: { apikey: publishableKey, "content-type": "application/json" },
      body: JSON.stringify({ email, password: crypto.randomUUID() }),
    }),
  );
  if (!response.ok) throw new Error(`sign up answered ${response.status}: ${await response.text()}`);
  const { access_token, user } = (await response.json()) as { access_token: string; user: { id: string } };
  return { id: user.id, email, token: access_token };
}

export type Call = (method: string, path: string, body?: object | Uint8Array | ReadableStream) => Promise<Response>;

// Calls the API as that person: an object travels as JSON; bytes and streams, as they are.
export const as =
  (url: URL, token?: string): Call =>
  (method, path, body) => {
    const binary = body instanceof Uint8Array || body instanceof ReadableStream;
    return fetch(new URL(path, url), {
      method,
      headers: {
        ...(token ? { authorization: `Bearer ${token}` } : {}),
        ...(body ? { "content-type": binary ? "application/octet-stream" : "application/json" } : {}),
      },
      ...(body ? { body: binary ? (body as Uint8Array<ArrayBuffer>) : JSON.stringify(body), duplex: "half" } : {}),
    } as RequestInit);
  };

// Enters the room of a diagram as a browser does: with a ticket of its own, in the subprotocol.
export async function enterRoom(url: URL, call: Call, diagramId: string) {
  const { ticket } = (await (await call("POST", `/diagrams/${diagramId}/room-ticket`)).json()) as { ticket: string };
  return connectWith(url, diagramId, ticket);
}
export async function connectWith(url: URL, diagramId: string, ticket: string) {
  const address = new URL(`/rooms/${diagramId}`, url);
  address.protocol = "ws:";
  const socket = new WebSocket(address, ["bpmnsmart.v1", `ticket.${ticket}`]);
  const connection = listen(socket as unknown as Parameters<typeof listen>[0]);
  await new Promise((resolve, reject) => {
    socket.addEventListener("open", resolve);
    socket.addEventListener("error", () => reject(new Error("the connection was refused")));
  });
  return connection;
}

interface Operation {
  security?: object[];
  requestBody?: { content: Record<string, object> };
}
const contract = JSON.parse(readFileSync("docs/openapi/api.openapi.json", "utf8")) as {
  paths: Record<string, Record<string, Operation>>;
};
// Every route that asks for a session, as the contract tells it, with a body it would accept.
export const PRIVATE_ROUTES = Object.entries(contract.paths).flatMap(([path, methods]) =>
  Object.entries(methods)
    .filter(([, { security }]) => security)
    .map(([method, { requestBody }]) => {
      const type = Object.keys(requestBody?.content ?? {})[0];
      const body =
        type === undefined
          ? undefined
          : type.endsWith("json")
            ? { title: "Mine now" }
            : documentWith({ stolen: "yes" });
      return { method: method.toUpperCase(), path, body };
    }),
);

export const query = async <Row extends object>(text: string): Promise<Row[]> => {
  const sql = postgres(databaseUrl, { max: 1 });
  try {
    return await sql.unsafe<Row[]>(text);
  } finally {
    await sql.end();
  }
};

const docker = (...args: string[]) => execFileSync("docker", args, { stdio: "pipe" });

export const database = {
  // Only the administrator of the container may change it, and `postgres` is not one.
  logStatements(on: boolean) {
    const admin = ["exec", container, "psql", "-U", "supabase_admin", "-h", "/var/run/postgresql", "-d", "postgres"];
    docker(
      ...admin,
      "-c",
      `alter system set log_statement = '${on ? "all" : "none"}'`,
      "-c",
      "select pg_reload_conf()",
    );
  },
  now: () =>
    execFileSync("docker", ["exec", container, "date", "-u", "+%Y-%m-%dT%H:%M:%SZ"], { encoding: "utf8" }).trim(),
  logsSince(moment: string) {
    const { stdout, stderr } = spawnSync("docker", ["logs", "--since", moment, container], { encoding: "utf8" });
    return `${stdout}\n${stderr}`;
  },
  stop: () => docker("stop", "-t", "2", container),
  freeze: () => docker("pause", container),
  unfreeze: () => docker("unpause", container),
  async start() {
    docker("start", container);
    for (let attempt = 0; attempt < 100; attempt += 1) {
      try {
        await query("select 1");
        return;
      } catch {
        await new Promise((resolve) => setTimeout(resolve, 200));
      }
    }
    throw new Error("the database did not come back");
  },
};
