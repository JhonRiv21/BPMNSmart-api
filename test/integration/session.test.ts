import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { exportJWK, generateKeyPair, SignJWT } from "jose";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { as, PRIVATE_ROUTES, signUp, startWorker } from "./stack.ts";

const ID = "7d9f3c1e-0b52-4c1a-9a57-3f0c2f4b1a01";

describe("with the sessions of Supabase", () => {
  let worker: Awaited<ReturnType<typeof startWorker>>;
  beforeAll(async () => {
    worker = await startWorker();
  });
  afterAll(() => worker.server.close());

  it("[H19-06] the API says who the person is, and nothing else about them", async () => {
    const person = await signUp();
    const response = await as(worker.url, person.token)("GET", "/me");
    expect(response.status).toBe(200);
    expect(await response.text()).toBe(JSON.stringify({ id: person.id }));
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(JSON.stringify(worker.server.getLogs())).not.toContain(person.email);
  });
});

// An issuer of our own, so that each token differs from a good one in a single thing.
describe("with an issuer whose key we hold", () => {
  let worker: Awaited<ReturnType<typeof startWorker>>;
  let issuer: string;
  let keys: Awaited<ReturnType<typeof generateKeyPair>>;
  let keySet = "";
  const server = createServer((_request, response) => response.end(keySet));
  beforeAll(async () => {
    keys = await generateKeyPair("ES256");
    keySet = JSON.stringify({ keys: [{ ...(await exportJWK(keys.publicKey)), kid: "k", alg: "ES256" }] });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    issuer = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    worker = await startWorker({ AUTH_ISSUER: issuer });
  });
  afterAll(async () => {
    await worker.server.close();
    server.close();
  });

  const sign = (claims: object = {}, { privateKey } = keys) =>
    new SignJWT({ iss: issuer, aud: "authenticated", sub: ID, exp: Date.now() / 1000 + 60, ...claims })
      .setProtectedHeader({ alg: "ES256", kid: "k" })
      .sign(privateKey);

  it("takes a good one", async () => {
    expect((await as(worker.url, await sign())("GET", "/me")).status).toBe(200);
  });

  it("keeps telling good from bad with the keys it has when the issuer goes down", async () => {
    const foreign = await generateKeyPair("ES256");
    const own = createServer((_request, response) => response.end(keySet));
    await new Promise<void>((resolve) => own.listen(0, "127.0.0.1", resolve));
    const iss = `http://127.0.0.1:${(own.address() as AddressInfo).port}`;
    const other = await startWorker({ AUTH_ISSUER: iss });
    const answer = async (token: string) => (await as(other.url, token)("GET", "/me")).status;
    try {
      expect(await answer(await sign({ iss }))).toBe(200);
      own.closeAllConnections();
      await new Promise((resolve) => own.close(resolve));
      expect(await answer(await sign({ iss }))).toBe(200);
      expect(await answer(await sign({ iss, exp: 1 }))).toBe(401);
      expect(await answer(await sign({ iss }, foreign))).toBe(401);
    } finally {
      await other.server.close();
    }
  });

  it("does not blame the session when the issuer was never there: 503 on every route, and not a 401", async () => {
    const iss = "http://127.0.0.1:1";
    const other = await startWorker({ AUTH_ISSUER: iss });
    try {
      for (const { method, path, body } of PRIVATE_ROUTES) {
        const response = await as(other.url, await sign({ iss }))(method, path.replace("{diagramId}", ID), body);
        expect([response.status, await response.text()]).toEqual([503, '{"error":"service_unavailable"}']);
      }
      // What is not even a token can be told without any key.
      expect((await as(other.url, "hello")("GET", "/me")).status).toBe(401);
      expect((await as(other.url)("GET", "/me")).status).toBe(401);
      expect(JSON.stringify(other.server.getLogs())).toContain("IssuerUnavailableError");
    } finally {
      await other.server.close();
    }
  });

  it("[H19-05] refuses every route alike to whoever does not prove who they are", async () => {
    const tokens = {
      none: undefined,
      expired: await sign({ exp: Date.now() / 1000 - 5 }),
      anotherKey: await sign({}, await generateKeyPair("ES256")),
      anotherIssuer: await sign({ iss: "https://other.invalid" }),
      anotherAudience: await sign({ aud: "anon" }),
      anonymous: await sign({ is_anonymous: true }),
      notAToken: "hello",
    };
    expect(PRIVATE_ROUTES.map((r) => r.path)).toContain("/me");
    // Everything the answer carries but the time, so that the cause cannot slip out through a header either.
    const seen = async (response: Response) => ({
      status: response.status,
      body: await response.text(),
      headers: Object.fromEntries([...response.headers].filter(([name]) => name !== "date")),
    });
    for (const { method, path, body } of PRIVATE_ROUTES) {
      const ask = async (token: string | undefined) =>
        seen(await as(worker.url, token)(method, path.replace("{diagramId}", ID), body));
      const plain = await ask(undefined);
      expect(plain).toMatchObject({
        status: 401,
        body: '{"error":"unauthorized"}',
        headers: { "www-authenticate": "Bearer", "cache-control": "no-store" },
      });
      for (const [what, token] of Object.entries(tokens))
        expect(await ask(token), `${what} on ${method} ${path}`).toEqual(plain);
    }
    // The cause is in the log, and the token is not.
    const logs = JSON.stringify(worker.server.getLogs());
    expect(logs).toContain("ERR_JWT_EXPIRED");
    for (const token of Object.values(tokens)) if (token && token !== "hello") expect(logs).not.toContain(token);
  });
});
