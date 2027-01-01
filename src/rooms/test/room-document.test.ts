import { describe, expect, it } from "vitest";
import * as Y from "yjs";
import { MAX_DOCUMENT_BYTES } from "../limits.ts";
import { mostGrowth, RoomDocument } from "../room-document.ts";

// Always the same numbers for the same seed, so that what fails once fails again.
function dice(seed: number) {
  let state = seed;
  return (most: number) => {
    state = (Math.imul(state, 1103515245) + 12345) & 0x7fffffff;
    return state % most;
  };
}

type Roll = (most: number) => number;
// What people and libraries do to a document, with what makes it grow the most: cutting long pieces.
const EDITS: ((doc: Y.Doc, roll: Roll) => void)[] = [
  (doc, roll) => doc.getText("t").insert(roll(doc.getText("t").length + 1), "ab🧩".repeat(1 + roll(40))),
  (doc, roll) => cut(doc.getText("t"), roll, 1),
  (doc, roll) => cut(doc.getText("t"), roll, 30),
  (doc, roll) => cut(doc.getArray("a"), roll, 1),
  (doc, roll) =>
    doc.getArray("a").insert(
      roll(doc.getArray("a").length + 1),
      Array.from({ length: 50 }, (_, i) => i),
    ),
  (doc, roll) => {
    const text = doc.getText("t");
    if (text.length > 20) text.format(roll(text.length - 10), 5, { bold: roll(2) === 0 ? true : null });
  },
  (doc, roll) => doc.getMap("elements").set(`e${roll(20)}`, `value ${roll(1000)}`),
  (doc, roll) => doc.getMap("elements").delete(`e${roll(20)}`),
  (doc, roll) => {
    const element = new Y.Map();
    doc.getMap("elements").set(`e${roll(20)}`, element);
    for (let i = 0; i < 6; i += 1) element.set(`k${i}`, i);
    element.set("name", new Y.Text("a long name for a task"));
  },
  (doc, roll) => {
    const element = doc.getMap("elements").get(`e${roll(20)}`);
    if (element instanceof Y.Map) cut(element.get("name") as Y.Text, roll, 1);
  },
];
function cut(piece: Y.Text | Y.Array<unknown>, roll: Roll, length: number) {
  if (piece.length > length) piece.delete(roll(piece.length - length), length);
}

const contentless = (document: RoomDocument) => document.isEmpty && document.isWaiting;
const real = (document: RoomDocument) => document.encode().byteLength;

describe("what a document weighs", () => {
  it.each(Array.from({ length: 30 }, (_, i) => i + 1))("is never said to be less than it is (seed %i)", (seed) => {
    const roll = dice(seed);
    let stored = {};
    const document = new RoomDocument(() => stored);
    const people = Array.from({ length: 1 + roll(3) }, () => new Y.Doc());
    const late: Uint8Array[] = [];
    for (let step = 0; step < 150; step += 1) {
      const person = people[roll(people.length)] as Y.Doc;
      const known = Y.encodeStateVector(person);
      person.transact(() => {
        for (let i = roll(4); i >= 0; i -= 1) EDITS[roll(EDITS.length)]?.(person, roll);
      });
      const change = Y.encodeStateAsUpdate(person, known);
      // Some arrive late, after others that depend on them.
      if (roll(8) === 0) late.push(change);
      else expect(document.take(change).outcome).not.toBe("invalid");
      if (late.length > 2) document.take(late.shift() as Uint8Array);
      expect(document.size).toBeGreaterThanOrEqual(real(document));
      if (roll(10) === 0) stored = document.pack();
      // As when it wakes up.
      if (roll(20) === 0) {
        const again = new RoomDocument(() => stored);
        expect(again.size).toBeGreaterThanOrEqual(real(again));
      }
      if (roll(5) === 0) for (const other of people) Y.applyUpdate(other, document.encode());
    }
    expect(real(document)).toBeGreaterThan(1000);
  });

  it("keeps every change that arrives before the one it depends on", () => {
    const doc = new Y.Doc();
    const changes: Uint8Array[] = [];
    doc.on("update", (update: Uint8Array) => changes.push(update));
    for (const letter of "abcd") doc.getText("t").insert(doc.getText("t").length, letter);
    const [first, ...others] = changes as [Uint8Array, ...Uint8Array[]];
    let stored = {};
    const document = new RoomDocument(() => stored);
    for (const change of others) expect(document.take(change)).toEqual({ outcome: "changed", news: [] });
    stored = document.pack();
    const again = new RoomDocument(() => stored);
    expect(contentless(again)).toBe(true);
    const taken = again.take(first);
    // What was waiting is passed on with what it waited for.
    const other = new Y.Doc();
    if (taken.outcome === "changed") for (const change of taken.news) Y.applyUpdate(other, change);
    expect(other.getText("t").toJSON()).toBe("abcd");
    const copy = new Y.Doc();
    Y.applyUpdate(copy, again.encode());
    expect(copy.getText("t").toJSON()).toBe("abcd");
  });

  it("what is repeated or empty is nothing new, also while something waits", () => {
    const doc = new Y.Doc();
    const changes: Uint8Array[] = [];
    doc.on("update", (update: Uint8Array) => changes.push(update));
    doc.getMap("m").set("a", "1");
    doc.getMap("m").set("b", "2");
    doc.getMap("m").set("c", "3");
    doc.getMap("m").delete("b");
    doc.getMap("m").delete("a");
    const [, second, third, ...deletions] = changes as [Uint8Array, Uint8Array, Uint8Array, ...Uint8Array[]];
    const document = new RoomDocument(() => ({}));
    for (const change of [third, second, ...deletions]) expect(document.take(change).outcome).toBe("changed");
    for (const change of [second, ...deletions, third, new Uint8Array([0, 0]), document.encode(), second])
      expect(document.take(change)).toEqual({ outcome: "nothing_new" });
  });

  it("does not take the document over its limit, one letter at a time", () => {
    const doc = new Y.Doc();
    doc.getText("t").insert(0, "x".repeat(MAX_DOCUMENT_BYTES - 40_000));
    const whole = Y.encodeStateAsUpdate(doc);
    const document = new RoomDocument(() => ({ whole }));
    let change = new Uint8Array();
    doc.on("update", (update: Uint8Array) => (change = new Uint8Array(update)));
    let taken;
    for (let i = 0; i < 6_000 && taken !== "too_large"; i += 1) {
      doc.getText("t").delete(10 + i * 50, 1);
      taken = document.take(change).outcome;
    }
    expect(taken).toBe("too_large");
    expect(real(document)).toBeLessThanOrEqual(MAX_DOCUMENT_BYTES);
    expect(real(document)).toBeGreaterThan(MAX_DOCUMENT_BYTES - 200);
  });

  it("a small change counts for little: measuring is for when the limit is near", () => {
    const doc = new Y.Doc();
    doc.getMap("elements").set("task", "x");
    expect(mostGrowth(Y.encodeStateAsUpdate(doc))).toBeLessThan(200);
  });
});
