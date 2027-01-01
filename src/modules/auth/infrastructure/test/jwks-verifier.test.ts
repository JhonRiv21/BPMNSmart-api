import { exportJWK, generateKeyPair, SignJWT, UnsecuredJWT } from "jose";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { createJwksVerifier, IssuerUnavailableError } from "../jwks-verifier.ts";

const ISSUER = "https://issuer.invalid/auth/v1";
const PERSON = "7d9f3c1e-0b52-4c1a-9a57-3f0c2f4b1a01";
type Keys = Awaited<ReturnType<typeof generateKeyPair>>;
let ours: Keys;
let foreign: Keys;
let published: object;
beforeAll(async () => {
  [ours, foreign] = await Promise.all([generateKeyPair("ES256"), generateKeyPair("ES256")]);
  published = { keys: [{ ...(await exportJWK(ours.publicKey)), kid: "current", alg: "ES256", use: "sig" }] };
});

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
});
afterEach(() => {
  vi.useRealTimers();
});

const token = (claims: Record<string, unknown> = {}, { key = ours, kid = "current" } = {}) =>
  new SignJWT({ iss: ISSUER, aud: "authenticated", sub: PERSON, exp: Date.now() / 1000 + 60, ...claims })
    .setProtectedHeader({ alg: "ES256", kid })
    .sign(key.privateKey);
const setup = (answer: () => Response = () => Response.json(published)) => {
  const fetch = vi.fn(() => Promise.resolve(answer()));
  return { fetch, verifier: createJwksVerifier({ issuer: ISSUER, audience: "authenticated", fetch }) };
};

describe("a token", () => {
  it("that is good says who it is, and the keys are asked for once", async () => {
    const { fetch, verifier } = setup();
    expect(await verifier.verify(await token())).toEqual({ userId: PERSON });
    expect(await verifier.verify(await token())).toEqual({ userId: PERSON });
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(fetch).toHaveBeenCalledWith(`${ISSUER}/.well-known/jwks.json`, expect.anything());
  });

  it("of someone with an account is taken, as Supabase writes it", async () => {
    expect(await setup().verifier.verify(await token({ is_anonymous: false }))).toEqual({ userId: PERSON });
  });

  it.each<[string, () => Promise<string> | string, string]>([
    ["expired", () => token({ exp: Date.now() / 1000 - 1 }), "ERR_JWT_EXPIRED"],
    ["that never expires", () => token({ exp: undefined }), "ERR_JWT_CLAIM_VALIDATION_FAILED"],
    ["of another issuer", () => token({ iss: "https://other.invalid" }), "ERR_JWT_CLAIM_VALIDATION_FAILED"],
    ["for another audience", () => token({ aud: "anon" }), "ERR_JWT_CLAIM_VALIDATION_FAILED"],
    ["without a person", () => token({ sub: undefined }), "ERR_JWT_CLAIM_VALIDATION_FAILED"],
    ["whose person is not an id", () => token({ sub: "admin" }), "sub_not_uuid"],
    ["whose person is a list with an id", () => token({ sub: [PERSON] }), "sub_not_uuid"],
    ["whose person is an object", () => token({ sub: { toString: 1 } }), "sub_not_uuid"],
    ["whose person is a number", () => token({ sub: 7 }), "sub_not_uuid"],
    ["of an anonymous session", () => token({ is_anonymous: true }), "anonymous"],
    ["signed with another key", () => token({}, { key: foreign }), "ERR_JWS_SIGNATURE_VERIFICATION_FAILED"],
    ["signed with a key nobody knows", () => token({}, { kid: "x" }), "ERR_JWKS_NO_MATCHING_KEY"],
    [
      "without a signature",
      () => new UnsecuredJWT({ iss: ISSUER, aud: "authenticated", sub: PERSON, exp: Date.now() / 1000 + 60 }).encode(),
      "ERR_JOSE_ALG_NOT_ALLOWED",
    ],
    [
      "signed with a shared secret",
      () =>
        new SignJWT({ iss: ISSUER, aud: "authenticated", sub: PERSON, exp: Date.now() / 1000 + 60 })
          .setProtectedHeader({ alg: "HS256", kid: "current" })
          .sign(new TextEncoder().encode(JSON.stringify(published))),
      "ERR_JOSE_ALG_NOT_ALLOWED",
    ],
    ["that is not one", () => "hello", "ERR_JWS_INVALID"],
    ["made of dots", () => "..", "ERR_JWS_INVALID"],
    ["with rubbish in its place", () => "e30.e30.%%%", "ERR_JWS_INVALID"],
  ])("%s is refused", async (_what, build, cause) => {
    expect(await setup().verifier.verify(await build())).toEqual({ cause });
  });
});

describe("the issuer", () => {
  it("is asked again when a new key appears, but not once per made-up key", async () => {
    let keys = published;
    const { fetch, verifier } = setup(() => Response.json(keys));
    await verifier.verify(await token());
    const next = await generateKeyPair("ES256");
    keys = { keys: [{ ...(await exportJWK(next.publicKey)), kid: "next", alg: "ES256" }] };

    for (let i = 0; i < 20; i += 1) await verifier.verify(await token({}, { kid: `made-up-${i}` }));
    expect(fetch).toHaveBeenCalledTimes(1);

    vi.setSystemTime(Date.now() + 31_000);
    expect(await verifier.verify(await token({}, { key: next, kid: "next" }))).toEqual({ userId: PERSON });
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  it.each<[string, () => Response]>([
    ["is down", () => new Response("no", { status: 500 })],
    [
      "cannot be reached",
      () => {
        throw new TypeError("network");
      },
    ],
    ["answers something else", () => new Response("<html>")],
    ["answers no keys", () => Response.json({})],
  ])("that %s is not the fault of the token", async (_what, answer) => {
    await expect(setup(answer).verifier.verify(await token())).rejects.toBeInstanceOf(IssuerUnavailableError);
  });

  it("is left alone for a while after it fails, and then it is asked again", async () => {
    let up = false;
    const { fetch, verifier } = setup(() => (up ? Response.json(published) : new Response("no", { status: 503 })));
    for (let i = 0; i < 5; i += 1) await expect(verifier.verify(await token())).rejects.toThrow();
    expect(fetch).toHaveBeenCalledTimes(1);
    up = true;
    vi.setSystemTime(Date.now() + 6_000);
    expect(await verifier.verify(await token())).toEqual({ userId: PERSON });
  });
});
