import { afterAll, beforeAll, describe, expect, it } from "vitest";
import * as Y from "yjs";
import { MAX_DOCUMENT_BYTES, MAX_STORED_BYTES } from "../../src/rooms/limits.ts";
import { contentOf, decoded, documentWith, synchronize } from "../../src/rooms/test/yjs-client.ts";
import { as, connectWith, database, enterRoom, query, signUp, startWorker, type Call } from "./stack.ts";

interface Diagram {
  id: string;
  updatedAt: string;
}
let worker: Awaited<ReturnType<typeof startWorker>>;
let api: Call;
beforeAll(async () => {
  worker = await startWorker();
  api = as(worker.url, (await signUp()).token);
});
afterAll(() => worker.server.close());

const json = async <T>(response: Promise<Response>) => (await (await response).json()) as T;
const create = (body: object = {}) => json<Diagram>(api("POST", "/diagrams", body));
const open = async (id: string, doc?: Y.Doc) => synchronize(await enterRoom(worker.url, api, id), doc);
const live = async (id: string) => {
  const response = await api("GET", `/diagrams/${id}/content`);
  return response.status === 200 ? decoded(new Uint8Array(await response.arrayBuffer())) : response.status;
};
// What Postgres has, without asking the room.
const inDatabase = async (id: string) => {
  const [row] = await query<{ content: Uint8Array }>(
    `select content from bpmnsmart.diagram_contents where diagram_id = '${id}'`,
  );
  return row && decoded(new Uint8Array(row.content));
};
const SOON = { timeout: 15_000, interval: 100 };

describe("rooms over real connections", () => {
  it("[H00-05] what one sends reaches the other in its room and nobody in another room", async () => {
    const [one, other] = [await create(), await create()];
    const [ana, ben] = [await open(one.id), await open(one.id)];
    const [eve, flo] = [await open(other.id), await open(other.id)];
    ana.elements.set("task", "from Ana");
    await expect.poll(() => contentOf(ben.doc)).toEqual({ task: "from Ana" });
    flo.elements.set("task", "from Flo");
    await expect.poll(() => contentOf(eve.doc)).toEqual({ task: "from Flo" });
    ben.elements.set("gateway", "from Ben");
    await expect.poll(() => contentOf(ana.doc)).toEqual({ task: "from Ana", gateway: "from Ben" });
    expect(contentOf(eve.doc)).toEqual({ task: "from Flo" });
    for (const { socket } of [ana, ben, eve, flo]) socket.close();
  });

  it("[H22-04] nobody else gets a ticket, and the answer is that there is no such diagram", async () => {
    const { id } = await create();
    const other = as(worker.url, (await signUp()).token);
    const response = await other("POST", `/diagrams/${id}/room-ticket`);
    expect([response.status, await response.json()]).toEqual([404, { error: "not_found" }]);
  });

  it("the ticket is in none of our logs", async () => {
    const { id } = await create();
    const { ticket } = await json<{ ticket: string }>(api("POST", `/diagrams/${id}/room-ticket`));
    await connectWith(worker.url, id, ticket);
    await expect(connectWith(worker.url, id, ticket)).rejects.toThrow("refused");
    await expect(connectWith(worker.url, id, `${ticket}x`)).rejects.toThrow("refused");
    const logs = JSON.stringify(worker.server.getLogs());
    for (const cause of ["used", "ERR_JWS_SIGNATURE_VERIFICATION_FAILED"])
      expect(logs).toMatch(new RegExp(`cause[\\\\":]+${cause}[^}]*ticket_rejected`));
    expect(logs).not.toContain(ticket);
  });

  it("[H22-02] what was confirmed is there after leaving at once", async () => {
    const { id } = await create();
    const ana = await open(id);
    ana.elements.set("task", "last one");
    await ana.saved();
    ana.socket.close();
    const again = await open(id);
    await expect.poll(() => contentOf(again.doc)).toEqual({ task: "last one" });
  });

  it("[H22-05] what the room confirms gets to the database, with its date, and without waiting when the last one leaves", async () => {
    const diagram = await create();
    const ana = await open(diagram.id);
    ana.elements.set("task", "confirmed");
    await ana.saved();
    expect(await live(diagram.id)).toEqual({ task: "confirmed" });
    expect(await inDatabase(diagram.id)).toBeUndefined();
    const left = Date.now();
    ana.socket.close();
    await expect.poll(() => inDatabase(diagram.id), SOON).toEqual({ task: "confirmed" });
    expect(Date.now() - left).toBeLessThan(5_000);
    const { updatedAt } = await json<Diagram>(api("GET", `/diagrams/${diagram.id}`));
    expect(Date.parse(updatedAt)).toBeGreaterThan(Date.parse(diagram.updatedAt));
  });

  it("[H22-05] with somebody still inside it gets there on its own", { timeout: 60_000 }, async () => {
    const { id } = await create();
    const ana = await open(id);
    ana.elements.set("task", "still drawing");
    await ana.saved();
    await expect.poll(() => inDatabase(id), { timeout: 30_000, interval: 500 }).toEqual({ task: "still drawing" });
    ana.socket.close();
  });

  it("[H22-08] the database gets one write per interval, however many the changes", async () => {
    const { id } = await create();
    const ana = await open(id);
    const since = database.now();
    database.logStatements(true);
    try {
      for (let i = 0; i < 200; i += 1) {
        ana.elements.set(`e${i}`, String(i));
        await new Promise((resolve) => setTimeout(resolve, 15));
      }
      await ana.saved();
      ana.socket.close();
      await expect.poll(async () => Object.keys((await inDatabase(id)) ?? {}).length, SOON).toBe(200);
      const writes = database.logsSince(since).match(/insert into bpmnsmart\.diagram_contents/g) ?? [];
      expect(writes).toHaveLength(1);
    } finally {
      database.logStatements(false);
    }
  });

  it("[H22-11] what the API saves and what the room has are one document", async () => {
    const { id } = await create();
    const [ana, ben] = [await open(id), await open(id)];
    ana.elements.set("task", "room");
    const response = await api("PUT", `/diagrams/${id}/content`, documentWith({ gateway: "api" }));
    expect(response.status).toBe(200);
    const both = { task: "room", gateway: "api" };
    await expect.poll(() => [contentOf(ana.doc), contentOf(ben.doc)]).toEqual([both, both]);
    expect(await live(id)).toEqual(both);
    const bytes = new Uint8Array(await (await api("GET", `/diagrams/${id}/content`)).arrayBuffer());
    expect(bytes).toEqual(new Uint8Array(Y.encodeStateAsUpdate(ana.doc)));
    for (const { socket } of [ana, ben]) socket.close();
    await expect.poll(() => inDatabase(id), SOON).toEqual(both);
  });

  it("many at once by both ways lose nothing", async () => {
    const { id } = await create();
    const people = await Promise.all(Array.from({ length: 5 }, () => open(id)));
    const keys = Array.from({ length: 20 }, (_, i) => `k${String(i).padStart(2, "0")}`);
    const answers = await Promise.all(
      keys.map((key, i) => {
        if (i % 4 === 0) return api("PUT", `/diagrams/${id}/content`, documentWith({ [key]: "api" }));
        people[i % 5]?.elements.set(key, "room");
        return undefined;
      }),
    );
    expect(answers.filter((a) => a && a.status !== 200)).toEqual([]);
    for (const { doc } of people) await expect.poll(() => Object.keys(contentOf(doc)).sort(), SOON).toEqual(keys);
    for (const { socket } of people) socket.close();
    await expect.poll(async () => Object.keys((await inDatabase(id)) ?? {}).sort(), SOON).toEqual(keys);
  });

  it("a content from before that is not a document has a code of its own, and a good one replaces it", async () => {
    const { id } = await create();
    await query(`insert into bpmnsmart.diagram_contents values ('${id}', '\\x89504e470d0a1a0a0001020304')`);
    const path = `/diagrams/${id}/content`;
    const response = await api("GET", path);
    expect([response.status, await response.json()]).toEqual([409, { error: "content_unreadable" }]);
    expect(await (await enterRoom(worker.url, api, id)).closed).toBe(4009);
    expect((await api("PUT", path, new Uint8Array([9, 9, 9]))).status).toBe(400);
    expect((await api("PUT", path, documentWith({ task: "new" }))).status).toBe(200);
    expect([await live(id), await inDatabase(id)]).toEqual([{ task: "new" }, { task: "new" }]);
  });

  it("a document that is already over the limit can be made smaller, and is saved while it is still over", async () => {
    const { id } = await create();
    const doc = new Y.Doc();
    doc.getText("t").insert(0, "x".repeat(MAX_DOCUMENT_BYTES + 50_000));
    const hex = Buffer.from(Y.encodeStateAsUpdate(doc)).toString("hex");
    await query(`insert into bpmnsmart.diagram_contents values ('${id}', '\\x${hex}')`);
    const ana = await open(id);
    await expect.poll(() => ana.doc.getText("t").length, SOON).toBe(MAX_DOCUMENT_BYTES + 50_000);
    ana.doc.getText("t").delete(0, 10_000);
    await ana.saved();
    ana.socket.close();
    const size = async () => {
      const [row] = await query<{ size: number }>(
        `select octet_length(content) as size from bpmnsmart.diagram_contents where diagram_id = '${id}'`,
      );
      return row?.size;
    };
    await expect.poll(size, SOON).toBe(Y.encodeStateAsUpdate(ana.doc).byteLength);
    expect(await size()).toBeGreaterThan(MAX_DOCUMENT_BYTES);
  });

  it("the table takes twice what the room does, and no more", async () => {
    const put = async (bytes: number) => {
      const { id } = await create();
      await query(`insert into bpmnsmart.diagram_contents values ('${id}', decode(repeat('00', ${bytes}), 'hex'))`);
    };
    await put(MAX_STORED_BYTES);
    await expect(put(MAX_STORED_BYTES + 1)).rejects.toThrow("diagram_contents_content_check");
  });

  it("what the table refuses is said with a code of its own, and not as an outage", async () => {
    const { id } = await create();
    const ana = await open(id);
    await query(`alter table bpmnsmart.diagram_contents add constraint for_this_test check (diagram_id <> '${id}')`);
    const path = `/diagrams/${id}/content`;
    try {
      const response = await api("PUT", path, documentWith({ task: "x" }));
      expect([response.status, await response.json()]).toEqual([422, { error: "content_refused" }]);
      await expect.poll(() => ana.numbers(101)).toEqual([[2]]);
    } finally {
      await query("alter table bpmnsmart.diagram_contents drop constraint for_this_test");
    }
    expect((await api("PUT", path, documentWith({ gateway: "y" }))).status).toBe(200);
    await expect.poll(() => ana.numbers(101)).toEqual([[2], [0]]);
    expect(await inDatabase(id)).toEqual({ task: "x", gateway: "y" });
    ana.socket.close();
  });

  it("saving too often through the API answers 429, and how long to wait", async () => {
    const { id } = await create();
    const codes: number[] = [];
    const started = Date.now();
    let last: Response | undefined;
    for (let i = 0; i < 13; i += 1) {
      last = await api("PUT", `/diagrams/${id}/content`, documentWith({ task: "x" }));
      codes.push(last.status);
    }
    expect(codes).toEqual([...Array.from({ length: 12 }, () => 200), 429]);
    expect(await last?.json()).toEqual({ error: "too_many_requests" });
    const wait = 60 - (Date.now() - started) / 1000;
    expect(Math.abs(Number(last?.headers.get("retry-after")) - wait)).toBeLessThan(3);
  }, 60_000);

  it("[H22-10] deleting closes the room and leaves nothing in it nor in the database", async () => {
    const { id } = await create();
    const [ana, ben] = [await open(id), await open(id)];
    ana.elements.set("task", "secret");
    await ana.saved();
    await api("PUT", `/diagrams/${id}/content`, documentWith({ more: "x" }));
    const late = await json<{ ticket: string }>(api("POST", `/diagrams/${id}/room-ticket`));
    expect((await api("DELETE", `/diagrams/${id}`)).status).toBe(204);
    expect(await Promise.all([ana.closed, ben.closed])).toEqual([4005, 4005]);
    expect(await inDatabase(id)).toBeUndefined();
    expect((await api("POST", `/diagrams/${id}/room-ticket`)).status).toBe(404);
    // Given before, and good for a minute: there is nothing to enter.
    await expect(connectWith(worker.url, id, late.ticket)).rejects.toThrow("refused");
    // Another with the same id starts empty: the room kept nothing.
    await create({ id });
    expect(await live(id)).toBe(204);
  });

  it("[H22-10] a room whose diagram is gone from the database empties itself", async () => {
    const { id } = await create();
    const ana = await open(id);
    ana.elements.set("task", "orphan");
    await ana.saved();
    await query(`delete from bpmnsmart.diagrams where id = '${id}'`);
    ana.socket.close();
    await ana.closed;
    await expect
      .poll(async () => {
        await create({ id });
        const content = await live(id);
        if (content !== 204) await query(`delete from bpmnsmart.diagrams where id = '${id}'`);
        return content;
      }, SOON)
      .toBe(204);
  });

  it("the database goes away and comes back: it is said, and nothing is lost", { timeout: 120_000 }, async () => {
    const { id } = await create();
    const ana = await open(id);
    ana.elements.set("task", "before");
    await ana.saved();
    database.stop();
    try {
      ana.elements.set("gateway", "meanwhile");
      await ana.saved();
      await expect.poll(() => ana.numbers(101), { timeout: 40_000, interval: 200 }).toEqual([[1]]);
    } finally {
      await database.start();
    }
    await expect.poll(() => ana.numbers(101), { timeout: 40_000, interval: 200 }).toEqual([[1], [0]]);
    expect(await inDatabase(id)).toEqual({ task: "before", gateway: "meanwhile" });
    ana.socket.close();
  });

  it("whoever leaves gets a clean goodbye", async () => {
    const { socket } = await open((await create()).id);
    const closed = new Promise<CloseEvent>((resolve) => socket.addEventListener("close", resolve));
    socket.close(1000);
    expect((await closed).wasClean).toBe(true);
  });
});
