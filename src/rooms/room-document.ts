import * as Y from "yjs";
import { COMPACT_BYTES, MAX_DOCUMENT_BYTES } from "./limits.ts";

// A whole copy of the document, and what changed since, apart so that a small change is a small write.
export interface StoredDocument {
  whole?: Uint8Array | undefined;
  recent?: Uint8Array | undefined;
}
export type Taken = "changed" | "nothing_new" | "too_large" | "invalid";

const NOTHING = 2; // bytes that Yjs takes to say that there is nothing

// A change may make the document grow by more than it weighs: taking one letter out of a long text leaves three pieces,
// each with a head of its own. Each thing it adds or range it deletes cuts two pieces at most, and a head takes up to 40
// bytes: the kind, two neighbours of two numbers each, and a length.
const CUTS_BYTES = 2 * 40;
// The counts that come before the pieces, which may need a byte more.
const COUNTS_BYTES = 64;

// The most the document can grow with this change, or undefined when looking into it costs as much as measuring.
export function mostGrowth(change: Uint8Array): number | undefined {
  if (change.byteLength > COMPACT_BYTES) return undefined;
  const { structs, ds } = Y.decodeUpdate(change);
  const ranges = [...ds.clients.values()].reduce((sum, { length }) => sum + length, 0);
  return change.byteLength + COUNTS_BYTES + CUTS_BYTES * (structs.length + ranges);
}

// A content from outside, written as this API writes it. undefined when it is not a Yjs document.
export function readContent(content: Uint8Array): Uint8Array | undefined {
  const doc = new Y.Doc();
  try {
    Y.applyUpdate(doc, content);
  } catch {
    return undefined;
  }
  const document = Y.encodeStateAsUpdate(doc);
  doc.destroy();
  // Yjs reads what starts with two zeros as an empty document, whatever comes after.
  return document.byteLength <= NOTHING && content.byteLength > NOTHING ? undefined : document;
}

// The document of a room in memory, and the changes it took and nobody has written yet.
export class RoomDocument {
  #doc = new Y.Doc();
  // Never less than what it takes, and exact when it is over the limit.
  #size = 0;
  #unwritten: Uint8Array[] = [];
  readonly #stored: () => StoredDocument;

  constructor(stored: () => StoredDocument) {
    this.#stored = stored;
    this.#load();
  }

  get hasUnwritten(): boolean {
    return this.#unwritten.length > 0;
  }

  // One that is not taken leaves everything as it was. Over the limit, only what makes it smaller is taken.
  take(update: Uint8Array): Taken {
    const before = this.#size;
    let isNew;
    try {
      isNew = this.#apply(update);
    } catch {
      this.#load();
      return "invalid";
    }
    if (!isNew) return "nothing_new";
    if (this.#size > MAX_DOCUMENT_BYTES && this.#size >= before) {
      this.#load();
      return "too_large";
    }
    this.#unwritten.push(update);
    return "changed";
  }

  // What to write, which from here on counts as written.
  pack(): StoredDocument {
    const { whole, recent } = this.#stored();
    const joined = Y.mergeUpdates(recent ? [recent, ...this.#unwritten] : this.#unwritten);
    this.#unwritten = [];
    if (whole && joined.byteLength <= COMPACT_BYTES) return { whole, recent: joined };
    const all = this.encode();
    this.#size = all.byteLength;
    return { whole: all };
  }

  // Never less than what it takes: measuring it exactly means encoding it, and that is only done near the limit.
  get size(): number {
    return this.#size;
  }

  encode(known?: Uint8Array): Uint8Array {
    return Y.encodeStateAsUpdate(this.#doc, known);
  }

  get stateVector(): Uint8Array {
    return Y.encodeStateVector(this.#doc);
  }

  get isEmpty(): boolean {
    return this.encode().byteLength <= NOTHING;
  }

  // Whether it brought anything. It throws half way through what is not an update.
  #apply(update: Uint8Array): boolean {
    const { store } = this.#doc;
    // The bytes and not what holds them, which Yjs changes in place.
    const waiting = [store.pendingStructs?.update, store.pendingDs];
    // What it did, which may be more than what it says: deleting something deletes what was inside.
    const done: Uint8Array[] = [];
    const note = (change: Uint8Array) => done.push(change);
    this.#doc.on("update", note);
    try {
      Y.applyUpdate(this.#doc, update);
    } finally {
      this.#doc.off("update", note);
    }
    // Yjs keeps aside, without telling, what depends on something that has not arrived.
    if (store.pendingStructs?.update !== waiting[0] || store.pendingDs !== waiting[1]) done.push(update);
    if (done.length === 0) return false;
    this.#size = done.reduce((sum, change) => sum + (mostGrowth(change) ?? Infinity), this.#size);
    if (this.#size > MAX_DOCUMENT_BYTES) this.#size = this.encode().byteLength;
    return true;
  }

  #load(): void {
    this.#doc.destroy();
    this.#doc = new Y.Doc();
    const { whole, recent } = this.#stored();
    if (whole) Y.applyUpdate(this.#doc, whole);
    this.#size = whole?.byteLength ?? NOTHING;
    for (const part of [recent, ...this.#unwritten]) if (part) this.#apply(part);
  }
}
