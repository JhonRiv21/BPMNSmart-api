import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { contentOf, decoded, documentWith } from "../../src/rooms/test/yjs-client.ts";
import * as Y from "yjs";
import { as, PRIVATE_ROUTES, query, signUp, startWorker, type Call, type Person } from "./stack.ts";

interface Diagram {
  id: string;
  title: string;
  createdAt: string;
  updatedAt: string;
}
let worker: Awaited<ReturnType<typeof startWorker>>;
let ana: Person;
let api: Call;
beforeAll(async () => {
  worker = await startWorker();
  ana = await signUp();
  api = as(worker.url, ana.token);
});
afterAll(() => worker.server.close());

const read = async <T>(response: Response | Promise<Response>) => (await (await response).json()) as T;
const created = (body: object = {}, call = api) => read<Diagram>(call("POST", "/diagrams", body));
const listed = async (call = api) => (await read<{ diagrams: Diagram[] }>(call("GET", "/diagrams"))).diagrams;
const newcomer = async () => as(worker.url, (await signUp()).token);
const bytesOf = async (response: Response) => new Uint8Array(await response.arrayBuffer());
const errorOf = async (response: Response) => [response.status, await response.json()];

describe("creating", () => {
  it("[H20-01] a diagram appears in the list of whoever created it", async () => {
    const response = await api("POST", "/diagrams", { title: "  Diagrama sin título " });
    expect(response.status).toBe(201);
    const diagram = await read<Diagram>(response);
    expect(Object.keys(diagram)).toEqual(["id", "title", "createdAt", "updatedAt"]);
    expect(diagram.title).toBe("Diagrama sin título");
    expect(await listed()).toContainEqual(diagram);
    expect(await read(api("GET", `/diagrams/${diagram.id}`))).toEqual(diagram);
    expect((await api("GET", `/diagrams/${diagram.id}/content`)).status).toBe(204);
  });

  it("works without a body", async () => {
    const response = await api("POST", "/diagrams");
    expect(response.status).toBe(201);
    expect((await read<Diagram>(response)).title).toBe("Untitled diagram");
  });

  it("twice with the same id is one diagram, also at once and in capitals", async () => {
    const id = crypto.randomUUID();
    const answers = await Promise.all([
      api("POST", "/diagrams", { id, title: "First" }),
      api("POST", "/diagrams", { id: id.toUpperCase(), title: "First" }),
    ]);
    expect(answers.map((a) => a.status).sort()).toEqual([200, 201]);
    const again = await api("POST", "/diagrams", { id, title: "Second" });
    expect(again.status).toBe(200);
    expect(await again.json()).toMatchObject({ id, title: "First" });
    expect((await listed()).filter((d) => d.id === id)).toHaveLength(1);
  });

  it("with the id of someone else's diagram is a 404, and theirs stays as it was", async () => {
    const mine = await created({ title: "Mine" });
    const response = await (await newcomer())("POST", "/diagrams", { id: mine.id, title: "Theirs" });
    expect(await errorOf(response)).toEqual([404, { error: "not_found" }]);
    expect(await read(api("GET", `/diagrams/${mine.id}`))).toEqual(mine);
  });

  it("stops at 200 diagrams, even when several are created at once", async () => {
    const person = await signUp();
    const call = as(worker.url, person.token);
    await query(
      `insert into bpmnsmart.diagrams (id, owner_id, title)
       select gen_random_uuid(), '${person.id}', 'n' from generate_series(1, 198)`,
    );
    const answers = await Promise.all(Array.from({ length: 6 }, () => call("POST", "/diagrams", { title: "x" })));
    expect(answers.map((a) => a.status).sort()).toEqual([201, 201, 409, 409, 409, 409]);
    expect(await errorOf(await call("POST", "/diagrams"))).toEqual([409, { error: "diagram_limit_reached" }]);
    const diagrams = await listed(call);
    expect(diagrams).toHaveLength(200);
    // Trying again a creation that did happen is not a new one.
    expect((await call("POST", "/diagrams", { id: diagrams[0]?.id })).status).toBe(200);
  });
});

describe("using", () => {
  it.each(["true", "false"])(
    "[H20-02] what is saved comes back whole, with PREPARED_STATEMENTS=%s",
    async (PREPARED_STATEMENTS) => {
      const other = await startWorker({ PREPARED_STATEMENTS });
      try {
        const call = as(other.url, ana.token);
        const diagram = await created({ title: "Purchase" }, call);
        const path = `/diagrams/${diagram.id}/content`;
        const mine = new Y.Doc();
        for (const name of ["first", "Ñandú 🧩"]) {
          mine.getMap("elements").set(name, "x".repeat(300));
          const saved = await call("PUT", path, new Uint8Array(Y.encodeStateAsUpdate(mine)));
          expect(saved.status).toBe(200);
          expect(Date.parse((await read<Diagram>(saved)).updatedAt)).toBeGreaterThan(Date.parse(diagram.updatedAt));
          const response = await call("GET", path);
          expect(response.status).toBe(200);
          expect(response.headers.get("content-type")).toBe("application/octet-stream");
          expect(response.headers.get("x-content-type-options")).toBe("nosniff");
          expect(response.headers.get("cache-control")).toBe("no-store");
          const copy = new Y.Doc();
          Y.applyUpdate(copy, await bytesOf(response));
          expect(Y.encodeStateAsUpdate(copy)).toEqual(Y.encodeStateAsUpdate(mine));
          expect(contentOf(copy)).toHaveProperty([name]);
        }
      } finally {
        await other.server.close();
      }
    },
  );

  it("[H20-04] the list has the last changed first, and is empty for whoever has none", async () => {
    const call = await newcomer();
    expect(await listed(call)).toEqual([]);
    const [a, b, c] = [
      await created({ title: "a" }, call),
      await created({ title: "b" }, call),
      await created({ title: "c" }, call),
    ];
    const titles = async () => (await listed(call)).map((d) => d.title);
    expect(await titles()).toEqual(["c", "b", "a"]);
    await call("PUT", `/diagrams/${a.id}/content`, documentWith({ a: "1" }));
    expect(await titles()).toEqual(["a", "c", "b"]);
    await call("PATCH", `/diagrams/${b.id}`, { title: "b2" });
    expect(await titles()).toEqual(["b2", "a", "c"]);
    expect((await listed(call)).map((d) => d.id)).toEqual([b.id, a.id, c.id]);
  });

  it("[H20-05] a new title is the one everywhere", async () => {
    const { id } = await created({ title: "Diagrama sin título" });
    const response = await api("PATCH", `/diagrams/${id}`, { title: " Compras " });
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ id, title: "Compras" });
    expect(await read(api("GET", `/diagrams/${id}`))).toMatchObject({ title: "Compras" });
    expect((await listed()).find((d) => d.id === id)?.title).toBe("Compras");
  });

  it("[H20-06] a deleted diagram is gone from the list and from its address", async () => {
    const { id } = await created();
    const kept = await created();
    expect((await api("DELETE", `/diagrams/${id}`)).status).toBe(204);
    const ids = (await listed()).map((d) => d.id);
    expect(ids).not.toContain(id);
    expect(ids).toContain(kept.id);
    for (const { method, path, body } of PRIVATE_ROUTES.filter((r) => r.path.includes("{diagramId}")))
      expect((await api(method, path.replace("{diagramId}", id), body)).status, `${method} ${path}`).toBe(404);
  });

  it("[H20-12] deleting leaves neither the diagram nor its content in the database", async () => {
    const { id } = await created();
    await api("PUT", `/diagrams/${id}/content`, documentWith({ a: "1" }));
    const rows = () =>
      query(
        `select 'diagram' as what from bpmnsmart.diagrams where id = '${id}'
         union all select 'content' from bpmnsmart.diagram_contents where diagram_id = '${id}'`,
      );
    expect(await rows()).toHaveLength(2);
    await api("DELETE", `/diagrams/${id}`);
    expect(await rows()).toEqual([]);
  });
});

describe("who may", () => {
  // It goes over every route of the contract with an id, so a new one that forgets the owner fails here.
  it("[H20-07] to anyone else, a diagram does not exist, and nothing they try touches it", async () => {
    const mine = await created({ title: "Mine" });
    const path = `/diagrams/${mine.id}`;
    const content = documentWith({ task: "mine" });
    const saved = await read<Diagram>(api("PUT", `${path}/content`, content));

    const other = await newcomer();
    const routes = PRIVATE_ROUTES.filter((r) => r.path.includes("{diagramId}"));
    expect(routes.map((r) => `${r.method} ${r.path}`)).toEqual(
      expect.arrayContaining([
        "GET /diagrams/{diagramId}",
        "GET /diagrams/{diagramId}/content",
        "PUT /diagrams/{diagramId}/content",
        "PATCH /diagrams/{diagramId}",
        "DELETE /diagrams/{diagramId}",
        "POST /diagrams/{diagramId}/room-ticket",
      ]),
    );
    for (const route of routes) {
      const response = await other(route.method, route.path.replace("{diagramId}", mine.id), route.body);
      expect(await errorOf(response), `${route.method} ${route.path}`).toEqual([404, { error: "not_found" }]);
    }
    expect(await listed(other)).toEqual([]);

    expect(await read(api("GET", path))).toEqual(saved);
    expect(await bytesOf(await api("GET", `${path}/content`))).toEqual(content);
  });
});

describe("limits", () => {
  const MAX = 2 * 1024 * 1024;
  // Sent in pieces, so there is no Content-Length to believe.
  const inPieces = (size: number) => {
    let left = size;
    return new ReadableStream<Uint8Array>({
      pull(controller) {
        if (left === 0) {
          controller.close();
          return;
        }
        const piece = Math.min(left, 64 * 1024);
        controller.enqueue(new Uint8Array(piece).fill(7));
        left -= piece;
      },
    });
  };

  it("[H20-09] what is over a limit is refused with its code, and what was saved stays", async () => {
    const diagram = await created({ title: "Purchase" });
    const path = `/diagrams/${diagram.id}`;
    const saved = await read<Diagram>(api("PUT", `${path}/content`, documentWith({ a: "1" })));

    const tooLarge = [413, { error: "content_too_large" }];
    expect(await errorOf(await api("PUT", `${path}/content`, inPieces(MAX + 1)))).toEqual(tooLarge);
    expect(await errorOf(await api("PUT", `${path}/content`, new Uint8Array(MAX + 1)))).toEqual(tooLarge);
    const invalid = [400, { error: "invalid_request" }];
    expect(await errorOf(await api("PATCH", path, { title: "x".repeat(121) }))).toEqual(invalid);
    for (const { method, path: route, body } of PRIVATE_ROUTES.filter((r) => r.path.includes("{diagramId}")))
      expect(await errorOf(await api(method, route.replace("{diagramId}", "not-an-id"), body))).toEqual(invalid);

    expect(await read(api("GET", path))).toEqual(saved);
    expect(decoded(await bytesOf(await api("GET", `${path}/content`)))).toEqual({ a: "1" });
  });

  it("the very limit is taken", async () => {
    const { id } = await created({ title: "🧩".repeat(120) });
    const weighing = (size: number) => {
      const doc = new Y.Doc();
      doc.clientID = 1; // at random, it would take more or fewer bytes
      doc.getMap("elements").set("big", "x".repeat(size));
      return new Uint8Array(Y.encodeStateAsUpdate(doc));
    };
    const near = MAX - 100; // MAX itself takes one more byte to write its length
    const whole = weighing(MAX - (weighing(near).byteLength - near));
    expect(whole.byteLength).toBe(MAX);
    expect((await api("PUT", `/diagrams/${id}/content`, whole)).status).toBe(200);
    expect((await bytesOf(await api("GET", `/diagrams/${id}/content`))).byteLength).toBe(MAX);
    // Small on its own, and too much with what there is.
    const more = await api("PUT", `/diagrams/${id}/content`, documentWith({ more: "y" }));
    expect(await errorOf(more)).toEqual([413, { error: "content_too_large" }]);
    expect((await bytesOf(await api("GET", `/diagrams/${id}/content`))).byteLength).toBe(MAX);
  });

  it("a title is kept in its composed form, and that is what is counted", async () => {
    const { id, title } = await created({ title: "e\u0301".repeat(120) });
    expect(title).toBe("\u00e9".repeat(120));
    expect((await api("PATCH", `/diagrams/${id}`, { title: "e\u0301".repeat(121) })).status).toBe(400);
  });

  it.each<[string, string, number]>([
    ["a zero-width space", "\u200b", 400],
    ["a Hangul filler", "\u3164", 400],
    ["an empty Braille cell", "\u2800", 400],
    ["a private character", "\ue000", 400],
    ["tags", "\u{e0041}\u{e0042}", 400],
    ["several of them with spaces", "\u200b \u3164 \u2060", 400],
    ...["202a", "202b", "202c", "202d", "202e", "2066", "2067", "2068", "2069"].map(
      (code): [string, string, number] => [
        `text with the direction control U+${code}`,
        `a${String.fromCharCode(Number.parseInt(code, 16))}b`,
        400,
      ],
    ),
    ["only a combining mark", "\u0301", 400],
    ["only the place of an object", "\ufffc", 400],
    ["only a character that is not one", "\uffff", 400],
    ["a line separator inside", "a\u2028b", 400],
    ["a line separator at the start", "\u2028a", 400],
    ["a paragraph separator at the end", "a \u2029", 400],
    ["Arabic and Latin with their direction marks", "\u0634\u061c BPMN\u200e 2", 200],
    ["a letter with a mark that has no composed form", "x\u0301", 200],
    ["a family", "\u{1f468}\u200d\u{1f469}\u200d\u{1f467}", 200],
    ["Arabic", "\u0634\u0631\u0627\u0621", 200],
    ["Persian with its joiner", "\u0645\u06cc\u200c\u062e\u0648\u0627\u0647\u0645", 200],
  ])("as a title, %s", async (_what, title, status) => {
    const { id } = await created();
    expect((await api("PATCH", `/diagrams/${id}`, { title })).status).toBe(status);
    expect((await api("POST", "/diagrams", { title })).status).toBe(status === 200 ? 201 : status);
  });

  it.each<[string, string, Uint8Array<ArrayBuffer>]>([
    [
      "bytes that are not UTF-8",
      "application/json",
      new Uint8Array([...Buffer.from('{"title":"'), 0xff, 0xfe, ...Buffer.from('"}')]),
    ],
    ["another charset", "application/json; charset=utf-16", new Uint8Array(Buffer.from('{"title":"x"}'))],
  ])("JSON in %s is refused, and not stored changed", async (_what, type, body) => {
    const { id } = await created({ title: "Purchase" });
    for (const [method, path] of [
      ["POST", "/diagrams"],
      ["PATCH", `/diagrams/${id}`],
    ] as const) {
      const headers = { authorization: `Bearer ${ana.token}`, "content-type": type };
      expect(await errorOf(await fetch(new URL(path, worker.url), { method, headers, body }))).toEqual([
        400,
        { error: "invalid_request" },
      ]);
    }
  });

  it.each(['"UTF-8"', "utf8"])("JSON that says it is %s is taken", async (charset) => {
    const headers = { authorization: `Bearer ${ana.token}`, "content-type": `application/json; charset=${charset}` };
    const response = await fetch(new URL("/diagrams", worker.url), { method: "POST", headers, body: '{"title":"ñ"}' });
    expect(response.status).toBe(201);
    expect(await response.json()).toMatchObject({ title: "ñ" });
  });

  it.each<[string, number, string, string | undefined, string]>([
    ["an empty title", 400, "application/json", '{"title":"   "}', "PATCH"],
    ["a title that is not text", 400, "application/json", '{"title":7}', "PATCH"],
    ["no title", 400, "application/json", "{}", "PATCH"],
    ["a null byte, which Postgres cannot store", 400, "application/json", '{"title":"a\\u0000b"}', "PATCH"],
    ["half a character", 400, "application/json", '{"title":"\\ud800"}', "PATCH"],
    ["something that is not JSON", 400, "application/json", "{", "PATCH"],
    ["a list", 400, "application/json", "[]", "PATCH"],
    ["nothing", 400, "application/json", "", "PATCH"],
    ["a form", 415, "text/plain", "title=x", "PATCH"],
    ["a huge JSON", 413, "application/json", `{"title":"x","more":"${"y".repeat(20_000)}"}`, "PATCH"],
    ["a content without bytes", 400, "application/octet-stream", undefined, "PUT"],
    ["a content that is not a document", 400, "application/octet-stream", "hello", "PUT"],
    ["a content that says it is a page", 415, "text/html", "<html>", "PUT"],
  ])("%s answers %i and changes nothing", async (_what, status, type, body, method) => {
    const diagram = await created({ title: "Purchase" });
    const path = `/diagrams/${diagram.id}`;
    const response = await fetch(new URL(method === "PUT" ? `${path}/content` : path, worker.url), {
      method,
      headers: { authorization: `Bearer ${ana.token}`, "content-type": type },
      ...(body === undefined ? {} : { body }),
    });
    expect(response.status).toBe(status);
    expect(Object.keys((await response.json()) as object)).toEqual(["error"]);
    expect(await read(api("GET", path))).toEqual(diagram);
  });
});
