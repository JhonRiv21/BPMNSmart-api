import * as Y from "yjs";
import { COMPACT_BYTES, MAX_DOCUMENT_BYTES, MAX_STORED_BYTES, MAX_WAITING_BYTES } from "./limits.ts";

// A whole copy of the document, and what changed since, apart so that a small change is a small write.
export interface StoredDocument {
  whole?: Uint8Array | undefined;
  recent?: Uint8Array | undefined;
}
// news: what to pass on. Empty when all it brought is waiting for something else.
export type Taken =
  { outcome: "changed"; news: Uint8Array[] } | { outcome: "nothing_new" | "too_large" | "incomplete" | "invalid" };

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
//
// A change may arrive before another it depends on. Yjs keeps it waiting, where nobody sees it or can delete it. So it is
// written, but it is not part of the document: it does not count for its size, and nobody is sent it until it fits in.
export class RoomDocument {
  #doc = new Y.Doc();
  // Never less than what it takes, and exact when it is over the limit.
  #size = 0;
  #unwritten: Uint8Array[] = [];
  #hasNewWaiting = false;
  readonly #stored: () => StoredDocument;

  constructor(stored: () => StoredDocument) {
    this.#stored = stored;
    this.#load();
  }

  get hasUnwritten(): boolean {
    return this.#unwritten.length > 0;
  }

  get isWaiting(): boolean {
    const { pendingStructs, pendingDs } = this.#doc.store;
    return pendingStructs !== null || pendingDs !== null;
  }

  // Whether something more started to wait since the last time it was packed.
  get hasNewWaiting(): boolean {
    return this.#hasNewWaiting;
  }

  // One that is not taken leaves everything as it was. Over the limit, only what makes it smaller or only deletes is
  // taken: a small deletion may weigh more than what it frees.
  take(update: Uint8Array): Taken {
    const [before, waitingBefore] = [this.#size, this.#waiting()];
    let news;
    try {
      news = this.#apply(update);
    } catch {
      this.#load();
      return { outcome: "invalid" };
    }
    const waiting = this.#waiting();
    const isWaitingNew = !isSame(waiting, waitingBefore);
    if (news.length === 0 && !isWaitingNew) return { outcome: "nothing_new" };
    if (isWaitingNew && waiting.byteLength > MAX_WAITING_BYTES && waiting.byteLength > waitingBefore.byteLength) {
      this.#load();
      return { outcome: "incomplete" };
    }
    if (news.length > 0 && this.#size > MAX_DOCUMENT_BYTES && this.#size >= before) {
      const isCleaning = before > MAX_DOCUMENT_BYTES && this.#size <= MAX_STORED_BYTES && news.every(onlyDeletes);
      if (!isCleaning) {
        this.#load();
        return { outcome: "too_large" };
      }
    }
    this.#unwritten.push(update);
    this.#hasNewWaiting ||= isWaitingNew && waiting.byteLength > 0;
    return { outcome: "changed", news };
  }

  // What to write, which from here on counts as written. What waits can be left out, for good.
  pack({ dropWaiting = false } = {}): StoredDocument {
    const { whole, recent } = this.#stored();
    const joined = Y.mergeUpdates(recent ? [recent, ...this.#unwritten] : this.#unwritten);
    this.#unwritten = [];
    this.#hasNewWaiting = false;
    if (dropWaiting) [this.#doc.store.pendingStructs, this.#doc.store.pendingDs] = [null, null];
    else if (whole && joined.byteLength <= COMPACT_BYTES) return { whole, recent: joined };
    const all = Y.encodeStateAsUpdate(this.#doc);
    this.#size = all.byteLength;
    this.#measureIfOver();
    return { whole: all };
  }

  // Never less than what it takes: measuring it exactly means encoding it, and that is only done near the limit.
  get size(): number {
    return this.#size;
  }

  // Without what waits.
  encode(known?: Uint8Array): Uint8Array {
    const { store } = this.#doc;
    const { pendingStructs, pendingDs } = store;
    [store.pendingStructs, store.pendingDs] = [null, null];
    try {
      return Y.encodeStateAsUpdate(this.#doc, known);
    } finally {
      [store.pendingStructs, store.pendingDs] = [pendingStructs, pendingDs];
    }
  }

  get stateVector(): Uint8Array {
    return Y.encodeStateVector(this.#doc);
  }

  get isEmpty(): boolean {
    return this.encode().byteLength <= NOTHING;
  }

  // What it did to the document, for the others: with what was waiting for it, and without what is left waiting. It
  // throws half way through what is not an update.
  #apply(update: Uint8Array): Uint8Array[] {
    const news: Uint8Array[] = [];
    const note = (change: Uint8Array) => news.push(change);
    this.#doc.on("update", note);
    try {
      Y.applyUpdate(this.#doc, update);
    } finally {
      this.#doc.off("update", note);
    }
    this.#size = news.reduce((sum, change) => sum + (mostGrowth(change) ?? Infinity), this.#size);
    this.#measureIfOver();
    return news;
  }

  #measureIfOver(): void {
    if (this.#size > MAX_DOCUMENT_BYTES) this.#size = this.encode().byteLength;
  }

  // Always written the same way: Yjs makes it again with each change, in another order.
  #waiting(): Uint8Array {
    const { pendingStructs, pendingDs } = this.#doc.store;
    const parts = [pendingStructs?.update, pendingDs].filter((part) => part instanceof Uint8Array);
    return parts.length === 0 ? new Uint8Array() : Y.mergeUpdatesV2([...parts, ...parts]);
  }

  #load(): void {
    this.#doc.destroy();
    this.#doc = new Y.Doc();
    const { whole, recent } = this.#stored();
    if (whole) Y.applyUpdate(this.#doc, whole);
    this.#size = whole?.byteLength ?? NOTHING;
    this.#measureIfOver();
    for (const part of [recent, ...this.#unwritten]) if (part) this.#apply(part);
  }
}

const isSame = (one: Uint8Array, other: Uint8Array) =>
  one.byteLength === other.byteLength && one.every((byte, i) => byte === other[i]);
const onlyDeletes = (change: Uint8Array) => Y.decodeUpdate(change).structs.length === 0;
