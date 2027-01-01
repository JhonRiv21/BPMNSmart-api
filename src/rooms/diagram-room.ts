import { DurableObject } from "cloudflare:workers";
import type { Env } from "../platform/config/env.ts";
import { describeError, logger } from "../platform/logger/logger.ts";
import type { ErrorBody } from "../platform/http/errors.ts";
import {
  CLOSE,
  FIRST_WRITE_MS,
  MAX_AWARENESS_BYTES,
  MAX_CONNECTIONS,
  MAX_DOCUMENT_BYTES,
  MAX_MESSAGE_BYTES,
  MAX_STAY_MS,
  MAX_WAITING_MS,
  PASS_HEADER,
  PING,
  PONG,
  PROTOCOL,
  RETRY_FIRST_MS,
  RETRY_MOST_MS,
  SAVE_EVERY_MS,
  WRITE_SPACING_MS,
} from "./limits.ts";
import {
  queryAwarenessMessage,
  readMessage,
  savingMessage,
  sizeMessage,
  step1Message,
  step2Message,
  storedMessage,
  updateMessage,
} from "./messages.ts";
import type { DiagramRef, Pass, Read, Removed, RoomContents, Saved } from "./ports.ts";
import { DATABASE } from "./protocol.ts";
import { readContent, RoomDocument } from "./room-document.ts";
import { RoomStore } from "./room-store.ts";

// What a connection carries with it while the room sleeps.
interface Seat {
  mayEdit: boolean;
  until: number;
  // Changes that came through it, and how many of them are in the storage.
  received: number;
  stored: number;
}

// One room per diagram. It holds the document, passes each change on to the others, writes them to its own storage in
// batches, tells whoever sent them, and now and then takes the whole to Postgres.
//
// Between messages it can leave memory with its sockets open. Whatever has to survive that is in the storage or in the
// seat of each connection; the fields below can be lost at any moment.
export abstract class DiagramRoom extends DurableObject<Env> {
  protected abstract readonly contents: RoomContents;
  readonly #store: RoomStore;
  #document: RoomDocument | undefined;
  #opening: Promise<Opened> | undefined;
  #saving: Promise<unknown> = Promise.resolve();
  #changedSinceSave = false;
  #writeTimer: ReturnType<typeof setTimeout> | null = null;
  #lastWrite = 0;
  #waitingForWrite: (() => void)[] = [];
  // Goes up when the diagram is deleted, so that whatever was half way does not bring it back.
  #life = 0;

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    this.#store = new RoomStore(ctx.storage);
    ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair(PING, PONG));
    // Changes that were in memory only, and nobody was told that they were safe.
    for (const socket of this.#connected()) {
      const { received, stored } = seatOf(socket);
      if (received > stored) bye(socket, CLOSE.roomRestarted);
    }
  }

  // Someone with a pass the Worker has checked.
  override async fetch(request: Request): Promise<Response> {
    const pass = JSON.parse(request.headers.get(PASS_HEADER) ?? "") as Pass;
    const opened = await this.#open(pass);
    if (opened === "no_diagram") return refuse("not_found", 404);
    if (opened === "unavailable") return refuse("service_unavailable", 503);

    const { 0: client, 1: server } = new WebSocketPair();
    const answer = new Response(null, {
      status: 101,
      webSocket: client,
      headers: { "Sec-WebSocket-Protocol": PROTOCOL },
    });
    // Let in only to be told why: a browser cannot read the answer of a refused upgrade.
    const turnAway = (why: { code: number; reason: string }) => {
      server.accept();
      bye(server, why);
      return answer;
    };
    if (opened === "unreadable") return turnAway(CLOSE.contentUnreadable);
    if (this.#connected().length >= MAX_CONNECTIONS) return turnAway(CLOSE.roomFull);
    const entry = this.#store.useTicket(pass.ticketId);
    if (entry === "too_often") return turnAway(CLOSE.tooOften);
    if (entry === "used") {
      logger.info("ticket_rejected", { diagramId: pass.diagramId, cause: "used" });
      return refuse("unauthorized", 401);
    }
    this.ctx.acceptWebSocket(server);
    const mayEdit = pass.permission === "edit";
    sit(server, { mayEdit, until: Date.now() + MAX_STAY_MS, received: 0, stored: 0 });
    this.#setAlarm();
    const document = this.#doc();
    server.send(sizeMessage(document.size, MAX_DOCUMENT_BYTES));
    // Whoever may only look is not asked for what it has.
    if (mayEdit) server.send(step1Message(document.stateVector));
    const { failures, isRefused } = this.#store.saving;
    if (isRefused) server.send(savingMessage(DATABASE.refuses));
    else if (failures > 0) server.send(savingMessage(DATABASE.doesNotAnswer));
    this.#tellOthers(server, queryAwarenessMessage());
    return answer;
  }

  override webSocketMessage(sender: WebSocket, data: string | ArrayBuffer): void {
    this.#showOut();
    // Closed by us, now or before, with messages still on their way.
    if (sender.readyState !== WebSocket.OPEN) return;
    if (typeof data === "string") {
      bye(sender, CLOSE.unsupportedData);
      return;
    }
    if (data.byteLength > MAX_MESSAGE_BYTES) {
      bye(sender, CLOSE.messageTooBig);
      return;
    }
    const bytes = new Uint8Array(data);
    const message = readMessage(bytes);
    switch (message?.kind) {
      case "step1":
        this.#sync(sender, message.stateVector);
        return;
      case "change":
        this.#receive(sender, message.update);
        return;
      case "awareness":
      case "query_awareness":
        if (bytes.byteLength > MAX_AWARENESS_BYTES) bye(sender, CLOSE.messageTooBig);
        else this.#tellOthers(sender, bytes);
        return;
      case undefined:
        bye(sender, CLOSE.invalidMessage);
    }
  }

  // The runtime does not answer the close of a hibernating socket: without this, whoever leaves waits for a timeout.
  override webSocketClose(socket: WebSocket, code: number, farewell: string): void {
    // Only these may be sent back; the rest are signs of the protocol, such as 1005, "no code was given".
    if (code === 1000 || (code >= 3000 && code <= 4999)) socket.close(code, farewell);
    else socket.close();
    this.#someoneLeft(socket);
  }

  override webSocketError(socket: WebSocket): void {
    this.#someoneLeft(socket);
  }

  override async alarm(): Promise<void> {
    this.#store.alarmWentOff();
    this.#showOut();
    const { at } = this.#store.saving;
    if (at !== undefined && at <= Date.now()) await this.#save();
    this.#setAlarm();
  }

  // The three below are for the routes of the API, which have already checked whose diagram it is. They go through the
  // room even when nobody is in it, so there is never a second way to the content to race with this one.
  async read(diagram: DiagramRef): Promise<Read> {
    const opened = await this.#open(diagram);
    if (opened !== "open") return { outcome: opened };
    const document = this.#doc();
    return { outcome: "read", content: document.isEmpty ? null : document.encode() };
  }

  async save(diagram: DiagramRef, content: Uint8Array): Promise<Saved> {
    const opened = await this.#open(diagram);
    if (opened === "no_diagram" || opened === "unavailable") return { outcome: opened };
    const seconds = this.#store.secondsToWait();
    if (seconds > 0) return { outcome: "too_often", seconds };
    if (opened === "unreadable") {
      // Nobody can draw what there is. A good document takes its place, and anything else leaves it there.
      const document = readContent(content);
      if (!document) return { outcome: "invalid" };
      if (document.byteLength > MAX_DOCUMENT_BYTES) return { outcome: "too_large" };
      this.#store.begin({ diagramId: diagram.diagramId, ownerId: diagram.ownerId }, null);
    }
    const taken = this.#doc().take(content);
    if (taken.outcome !== "changed" && taken.outcome !== "nothing_new") return { outcome: taken.outcome };
    this.#store.countRequest();
    if (taken.outcome === "changed") {
      for (const change of taken.news) this.#tellOthers(undefined, updateMessage(change));
      this.#changed();
    }
    return this.#save();
  }

  async remove(diagram: DiagramRef): Promise<Removed> {
    if (!this.#isOf(diagram)) return { outcome: "no_diagram" };
    // Were the object to die after Postgres deletes and before the room does, this save would find no diagram, and
    // finish the work.
    const { saving } = this.#store;
    if (this.#store.diagram && saving.at === undefined) {
      this.#store.saving = { ...saving, at: Date.now() + RETRY_FIRST_MS };
      this.#setAlarm();
    }
    let removed;
    try {
      removed = await this.contents.remove(diagram);
    } catch (error) {
      return this.#failed("room_remove_failed", diagram, error) && { outcome: "unavailable" };
    }
    await this.#wipe();
    return { outcome: removed ? "removed" : "no_diagram" };
  }

  // Every way into the room goes through here or through #isOf (F-008): that a route has looked before is not enough.
  // It brings the content from Postgres the first time. From then on the room has it, and is ahead.
  async #open(diagram: DiagramRef): Promise<Opened> {
    if (!this.#store.diagram) {
      const opened = await (this.#opening ??= this.#bring(diagram).finally(() => (this.#opening = undefined)));
      if (opened !== "open") return opened;
    }
    return this.#store.diagram && this.#isOf(diagram) ? "open" : "no_diagram";
  }

  // Whether whoever asks has the owner right. A room without a diagram does not know, and Postgres is the one to say.
  #isOf({ ownerId }: DiagramRef): boolean {
    const { diagram } = this.#store;
    return !diagram || diagram.ownerId === ownerId;
  }

  async #bring({ diagramId, ownerId }: DiagramRef): Promise<Opened> {
    const life = this.#life;
    let content;
    try {
      content = await this.contents.read({ diagramId, ownerId });
    } catch (error) {
      return this.#failed("room_open_failed", { diagramId, ownerId }, error) && "unavailable";
    }
    if (content === undefined || life !== this.#life) return "no_diagram";
    const document = content && readContent(content);
    if (document === undefined) {
      // It stays where it is: here it would hide that someone mended it there.
      logger.error("room_content_unreadable", { diagramId });
      return "unreadable";
    }
    this.#store.begin({ diagramId, ownerId }, document);
    return "open";
  }

  #doc(): RoomDocument {
    return (this.#document ??= new RoomDocument(this.#store.document));
  }

  #sync(socket: WebSocket, stateVector: Uint8Array): void {
    let missing;
    try {
      missing = this.#doc().encode(stateVector);
    } catch {
      bye(socket, CLOSE.invalidMessage);
      return;
    }
    socket.send(step2Message(missing));
  }

  #receive(sender: WebSocket, update: Uint8Array): void {
    const seat = seatOf(sender);
    if (!seat.mayEdit) {
      bye(sender, CLOSE.readOnly);
      return;
    }
    const document = this.#doc();
    const taken = document.take(update);
    if (taken.outcome !== "changed" && taken.outcome !== "nothing_new") {
      bye(sender, NOT_TAKEN[taken.outcome]);
      return;
    }
    sit(sender, { ...seat, received: seat.received + 1 });
    if (taken.outcome === "changed") {
      for (const change of taken.news) this.#tellOthers(sender, updateMessage(change));
      this.#changed();
    } else if (!document.hasUnwritten) this.#confirm();
  }

  #changed(): void {
    this.#changedSinceSave = true;
    this.#writeTimer ??= setTimeout(() => this.#write(), Math.max(FIRST_WRITE_MS, this.#untilNextWrite()));
  }

  #untilNextWrite(): number {
    return this.#lastWrite + WRITE_SPACING_MS - Date.now();
  }

  // Once there is nothing that only the memory has. It may take as long as the spacing.
  async #written(): Promise<void> {
    if (!this.#document?.hasUnwritten) return;
    if (this.#untilNextWrite() <= 0) this.#write();
    else await new Promise<void>((resolve) => this.#waitingForWrite.push(resolve));
  }

  // Everything here happens without waiting for anything, so the storage takes it as one, and the runtime holds the
  // messages back until it is written.
  #write(): void {
    if (this.#writeTimer) clearTimeout(this.#writeTimer);
    this.#writeTimer = null;
    const [document, now] = [this.#document, Date.now()];
    if (!document?.hasUnwritten) return;
    const since = document.hasNewWaiting ? now : this.#store.waitingSince;
    this.#store.writeDocument(document.pack({ dropWaiting: since !== undefined && since <= now - MAX_WAITING_MS }));
    const waitingSince = document.isWaiting ? (since ?? now) : undefined;
    if (waitingSince !== this.#store.waitingSince) this.#store.waitingSince = waitingSince;
    this.#lastWrite = Date.now();
    const { saving } = this.#store;
    if (saving.at === undefined) this.#store.saving = { ...saving, at: now + SAVE_EVERY_MS };
    this.#setAlarm();
    this.#confirm();
    this.#showOut();
    for (const go of this.#waitingForWrite.splice(0)) go();
  }

  #confirm(): void {
    for (const socket of this.#connected()) {
      const seat = seatOf(socket);
      if (seat.received === seat.stored) continue;
      sit(socket, { ...seat, stored: seat.received });
      socket.send(storedMessage(seat.received));
    }
  }

  // One at a time: of two at once, the older could be the last to arrive.
  #save(): Promise<Saved> {
    const turn = this.#saving.then(() => this.#saveNow());
    this.#saving = turn.catch(() => undefined);
    return turn;
  }

  async #saveNow(): Promise<Saved> {
    // The storage first: were it behind Postgres when the object dies, the next save would undo this one.
    await this.#written();
    const { diagram } = this.#store;
    if (!diagram) return { outcome: "no_diagram" };
    const life = this.#life;
    this.#changedSinceSave = false;
    let updatedAt;
    try {
      updatedAt = await this.contents.save(diagram, this.#doc().encode());
    } catch (error) {
      if (life === this.#life) this.#tryLater();
      return this.#failed("room_save_failed", diagram, error) && { outcome: "unavailable" };
    }
    if (life !== this.#life) return { outcome: "no_diagram" };
    if (!updatedAt) {
      await this.#wipe();
      return { outcome: "no_diagram" };
    }
    const { at, failures, isRefused, requests } = this.#store.saving;
    const later = this.#changedSinceSave ? { at: Date.now() + SAVE_EVERY_MS } : {};
    if (updatedAt === "refused") {
      logger.error("room_save_refused", { diagramId: diagram.diagramId });
      this.#store.saving = { ...later, failures: 0, isRefused: true, requests };
      this.#setAlarm();
      if (!isRefused) this.#tellOthers(undefined, savingMessage(DATABASE.refuses));
      return { outcome: "refused" };
    }
    if (failures > 0 || isRefused) this.#tellOthers(undefined, savingMessage(DATABASE.answers));
    if (at !== undefined || isRefused) this.#store.saving = { ...later, failures: 0, requests };
    this.#setAlarm();
    return { outcome: "saved", updatedAt };
  }

  #tryLater(): void {
    const { saving } = this.#store;
    const failures = saving.failures + 1;
    const wait = Math.min(RETRY_MOST_MS, RETRY_FIRST_MS * 2 ** (failures - 1));
    this.#store.saving = { at: Date.now() + wait, failures, requests: saving.requests };
    this.#setAlarm();
    if (failures === 1) this.#tellOthers(undefined, savingMessage(DATABASE.doesNotAnswer));
  }

  #someoneLeft(socket: WebSocket): void {
    if (this.#connected().some((other) => other !== socket)) return;
    // Without waiting for the spacing: there may be nobody left to keep the room in memory.
    this.#write();
    const { saving } = this.#store;
    if (saving.at === undefined || saving.failures > 0) return;
    // Through the alarm and not here: it happens even if the object dies now.
    this.#store.saving = { ...saving, at: Date.now() };
    this.#setAlarm();
  }

  // Whoever has been in for too long. With something still to write, it waits for that: they have to know it is safe.
  #showOut(): void {
    if (this.#document?.hasUnwritten) return;
    const late = this.#connected().filter((socket) => seatOf(socket).until <= Date.now());
    for (const socket of late) bye(socket, CLOSE.stayOver);
  }

  #setAlarm(): void {
    // Whoever should have left already is waiting for the next write, and not for an alarm.
    const soonest = Date.now() + WRITE_SPACING_MS;
    const moments = this.#connected().map((socket) => Math.max(soonest, seatOf(socket).until));
    const { at } = this.#store.saving;
    if (at !== undefined) moments.push(at);
    if (moments.length > 0) this.#store.wakeBy(Math.min(...moments));
  }

  async #wipe(): Promise<void> {
    this.#life += 1;
    if (this.#writeTimer) clearTimeout(this.#writeTimer);
    this.#writeTimer = null;
    this.#document = undefined;
    for (const socket of this.#connected()) bye(socket, CLOSE.diagramDeleted);
    await this.#store.wipe();
    for (const go of this.#waitingForWrite.splice(0)) go();
  }

  #tellOthers(sender: WebSocket | undefined, message: Uint8Array): void {
    for (const socket of this.#connected()) if (socket !== sender) socket.send(message);
  }

  #connected(): WebSocket[] {
    return this.ctx.getWebSockets().filter((socket) => socket.readyState === WebSocket.OPEN);
  }

  // Always true, to write the line and answer in one go.
  #failed(event: string, { diagramId }: DiagramRef, error: unknown): true {
    logger.error(event, { diagramId, ...describeError(error) });
    return true;
  }
}

const NOT_TAKEN = {
  invalid: CLOSE.invalidMessage,
  too_large: CLOSE.documentTooLarge,
  incomplete: CLOSE.missingChanges,
};

type Opened = "open" | "unreadable" | "no_diagram" | "unavailable";

const seatOf = (socket: WebSocket) => socket.deserializeAttachment() as Seat;
const sit = (socket: WebSocket, seat: Seat) => {
  socket.serializeAttachment(seat);
};
const bye = (socket: WebSocket, end: { code: number; reason: string }) => {
  socket.close(end.code, end.reason);
};
const refuse = (code: ErrorBody["error"], status: number) =>
  Response.json({ error: code } satisfies ErrorBody, { status });
