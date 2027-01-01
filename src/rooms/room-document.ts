import * as Y from "yjs";
import { COMPACT_BYTES, MAX_DOCUMENT_BYTES } from "./limits.ts";

// A whole copy of the document, and what changed since, apart so that a small change is a small write.
export interface StoredDocument {
  whole?: Uint8Array | undefined;
  recent?: Uint8Array | undefined;
}
export type Taken = "changed" | "nothing_new" | "too_large" | "invalid";

const NOTHING = 2; // bytes that Yjs takes to say that there is nothing

// The document of a room in memory, and the changes it took and nobody has written yet.
export class RoomDocument {
  #doc = new Y.Doc();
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

  // One that is not taken leaves everything as it was.
  take(update: Uint8Array): Taken {
    const { store } = this.#doc;
    const waiting = [store.pendingStructs, store.pendingDs];
    let isNew = false;
    const note = () => (isNew = true);
    this.#doc.on("update", note);
    try {
      Y.applyUpdate(this.#doc, update);
    } catch {
      this.#load();
      return "invalid";
    }
    this.#doc.off("update", note);
    // Yjs keeps aside, without telling, what depends on something that has not arrived.
    if (!isNew && store.pendingStructs === waiting[0] && store.pendingDs === waiting[1]) return "nothing_new";
    // Joining two updates never takes more than both, so the exact size, which costs, is only asked near the limit.
    this.#size += update.byteLength;
    if (this.#size > MAX_DOCUMENT_BYTES) {
      this.#size = this.encode().byteLength;
      if (this.#size > MAX_DOCUMENT_BYTES) {
        this.#load();
        return "too_large";
      }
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

  // Never less than what it takes, and at most a little more: measuring it exactly means encoding it.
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

  #load(): void {
    this.#doc.destroy();
    this.#doc = new Y.Doc();
    const { whole, recent } = this.#stored();
    const parts = [whole, recent, ...this.#unwritten].filter((part) => part !== undefined);
    for (const part of parts) Y.applyUpdate(this.#doc, part);
    this.#size = parts.reduce((sum, { byteLength }) => sum + byteLength, 0);
  }
}
