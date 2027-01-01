import type { StoredDocument } from "./room-document.ts";
import type { DiagramRef } from "./ports.ts";

// What Postgres does not have yet: when to try, and how many times in a row it failed.
export interface Unsaved {
  at: number;
  failures: number;
}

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

  get unsaved(): Unsaved | undefined {
    return this.#storage.kv.get<Unsaved>("unsaved");
  }

  set unsaved(unsaved: Unsaved | undefined) {
    if (unsaved) this.#storage.kv.put("unsaved", unsaved);
    else this.#storage.kv.delete("unsaved");
  }

  // Whether nobody had come in with it. Those that expired are forgotten: they no longer open anything.
  useTicket(id: string, expiresAt: number): boolean {
    const now = Date.now();
    const used = Object.entries(this.#storage.kv.get<Record<string, number>>("tickets") ?? {});
    if (used.some(([other]) => other === id)) return false;
    const live = used.filter(([, until]) => until > now);
    this.#storage.kv.put("tickets", Object.fromEntries([...live, [id, expiresAt]]));
    return true;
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
