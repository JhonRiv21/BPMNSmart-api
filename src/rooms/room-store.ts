import type { StoredDocument } from "./room-document.ts";
import { MAX_ENTRIES_PER_MINUTE, MAX_REQUESTS_PER_MINUTE, SAVE_EVERY_MS } from "./limits.ts";
import type { DiagramRef } from "./ports.ts";

// What there is to do about Postgres. It is one record, so that each step is one row.
export interface Saving {
  // When to try, while there is something it does not have.
  at?: number;
  // How many times in a row it did not answer.
  failures: number;
  // It answered that it does not take this document. Insisting would be of no use: the next change tries again.
  isRefused?: boolean;
  // When each save of the API in the last minute came.
  requests: number[];
}
const NOTHING_TO_SAVE: Saving = { failures: 0, requests: [] };
const MINUTE_MS = 60_000;

// The only one that touches the storage of a room. Each write is a row, and a day has 100,000 for the whole account:
// whoever wrote around this would also be writing around the spacing of the room.
export class RoomStore {
  readonly #storage: DurableObjectStorage;
  // undefined: not known, after waking up.
  #alarm: number | undefined;

  constructor(storage: DurableObjectStorage) {
    this.#storage = storage;
  }

  // Which diagram this is. It is there from the moment the content came from Postgres, and until it is deleted.
  get diagram(): DiagramRef | undefined {
    return this.#storage.kv.get<DiagramRef>("diagram");
  }

  begin(diagram: DiagramRef, content: Uint8Array | null): void {
    this.#storage.kv.put("diagram", diagram);
    if (content) this.#storage.kv.put("whole", content);
  }

  readonly document = (): StoredDocument => ({
    whole: this.#storage.kv.get<Uint8Array>("whole"),
    recent: this.#storage.kv.get<Uint8Array>("recent"),
  });

  writeDocument({ whole, recent }: StoredDocument): void {
    this.#storage.transactionSync(() => {
      if (recent) {
        this.#storage.kv.put("recent", recent);
        return;
      }
      this.#storage.kv.put("whole", whole);
      if (this.#storage.kv.get("recent") !== undefined) this.#storage.kv.delete("recent");
    });
  }

  // Since when nothing else has started to wait for a change that is missing. undefined: nothing waits.
  get waitingSince(): number | undefined {
    return this.#storage.kv.get<number>("waiting");
  }

  set waitingSince(moment: number | undefined) {
    if (moment !== undefined) this.#storage.kv.put("waiting", moment);
    else this.#storage.kv.delete("waiting");
  }

  get saving(): Saving {
    return this.#storage.kv.get<Saving>("saving") ?? NOTHING_TO_SAVE;
  }

  set saving(saving: Saving) {
    this.#storage.kv.put("saving", saving);
  }

  // Until the API may save again through this room. 0: now.
  secondsToWait(): number {
    const [first, ...others] = this.#requests();
    const isFull = others.length + 1 >= MAX_REQUESTS_PER_MINUTE;
    return first !== undefined && isFull ? Math.ceil((first + MINUTE_MS - Date.now()) / 1000) : 0;
  }

  // With a moment to save, so that what it brings is not forgotten if the object dies now.
  countRequest(): void {
    const { saving } = this;
    const now = Date.now();
    this.saving = { ...saving, at: saving.at ?? now + SAVE_EVERY_MS, requests: [...this.#requests(), now] };
  }

  readonly #requests = () => this.saving.requests.filter((moment) => moment > Date.now() - MINUTE_MS);

  // Each way in is kept for a minute, which is longer than its ticket can live: it serves to take each ticket once and
  // to count them. Only one that lets in writes.
  useTicket(id: string): "in" | "used" | "too_often" {
    const now = Date.now();
    const entries = Object.entries(this.#storage.kv.get<Record<string, number>>("entries") ?? {});
    if (entries.some(([other]) => other === id)) return "used";
    const live = entries.filter(([, moment]) => moment > now - MINUTE_MS);
    if (live.length >= MAX_ENTRIES_PER_MINUTE) return "too_often";
    this.#storage.kv.put("entries", Object.fromEntries([...live, [id, now]]));
    return "in";
  }

  // One alarm for everything: it is only moved to come sooner, and whoever wakes up early looks and sets the next.
  wakeBy(moment: number): void {
    if (this.#alarm !== undefined && this.#alarm <= moment) return;
    this.#alarm = moment;
    void this.#storage.setAlarm(moment);
  }

  alarmWentOff(): void {
    this.#alarm = undefined;
  }

  // The alarm goes too.
  async wipe(): Promise<void> {
    this.#alarm = undefined;
    await this.#storage.deleteAll();
  }
}
