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
import { RoomDocument } from "./room-document.ts";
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
  #opening: Promise<boolean> | undefined;
  #saving: Promise<unknown> = Promise.resolve();
  #changedSinceSave = false;
  #writeTimer: ReturnType<typeof setTimeout> | null = null;
  #lastWrite = 0;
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
    try {
      if (!(await this.#open(pass))) return refuse("not_found", 404);
    } catch (error) {
      return this.#failed("room_open_failed", pass, error) && refuse("service_unavailable", 503);
    }
    if (!this.#store.useTicket(pass.ticketId, pass.expiresAt)) return refuse("unauthorized", 401);

    const { 0: client, 1: server } = new WebSocketPair();
    const answer = new Response(null, {
      status: 101,
      webSocket: client,
      headers: { "Sec-WebSocket-Protocol": PROTOCOL },
    });
    if (this.#connected().length >= MAX_CONNECTIONS) {
      // Let in only to be told why: a browser cannot read the answer of a refused upgrade.
      server.accept();
      server.close(CLOSE.roomFull.code, CLOSE.roomFull.reason);
      return answer;
    }
    this.ctx.acceptWebSocket(server);
    const mayEdit = pass.permission === "edit";
    sit(server, { mayEdit, until: Date.now() + MAX_STAY_MS, received: 0, stored: 0 });
    this.#setAlarm();
    const document = this.#doc();
    server.send(sizeMessage(document.size, MAX_DOCUMENT_BYTES));
    // Whoever may only look is not asked for what it has.
    if (mayEdit) server.send(step1Message(document.stateVector));
    if (this.#store.unsaved?.failures) server.send(savingMessage(true));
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
    const { unsaved } = this.#store;
    if (unsaved && unsaved.at <= Date.now()) await this.#save();
    this.#setAlarm();
  }

  // The three below are for the routes of the API, which have already checked whose diagram it is. They go through the
  // room even when nobody is in it, so there is never a second way to the content to race with this one.
  async read(diagram: DiagramRef): Promise<Read> {
    try {
      if (!(await this.#open(diagram))) return { outcome: "no_diagram" };
    } catch (error) {
      return this.#failed("room_open_failed", diagram, error) && { outcome: "unavailable" };
    }
    const document = this.#doc();
    return { outcome: "read", content: document.isEmpty ? null : document.encode() };
  }

  async save(diagram: DiagramRef, content: Uint8Array): Promise<Saved> {
    try {
      if (!(await this.#open(diagram))) return { outcome: "no_diagram" };
    } catch (error) {
      return this.#failed("room_open_failed", diagram, error) && { outcome: "unavailable" };
    }
    const taken = this.#doc().take(content);
    if (taken === "invalid" || taken === "too_large") return { outcome: taken };
    if (taken === "changed") {
      this.#tellOthers(undefined, updateMessage(content));
      this.#changed();
    }
    return this.#save();
  }

  async remove(diagram: DiagramRef): Promise<Removed> {
    // Were the object to die after Postgres deletes and before the room does, this save would find no diagram, and
    // finish the work.
    if (this.#store.diagram && !this.#store.unsaved) {
      this.#store.unsaved = { at: Date.now() + RETRY_FIRST_MS, failures: 0 };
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

  // Brings the content from Postgres the first time. From then on the room has it, and is ahead. False: no such diagram.
  async #open(diagram: DiagramRef): Promise<boolean> {
    if (this.#store.diagram) return true;
    return (this.#opening ??= this.#bring(diagram).finally(() => (this.#opening = undefined)));
  }

  async #bring({ diagramId, ownerId }: DiagramRef): Promise<boolean> {
    const life = this.#life;
    const content = await this.contents.read({ diagramId, ownerId });
    if (content === undefined || life !== this.#life) return false;
    this.#store.begin({ diagramId, ownerId }, content);
    return true;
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
    if (taken === "invalid" || taken === "too_large") {
      bye(sender, taken === "invalid" ? CLOSE.invalidMessage : CLOSE.documentTooLarge);
      return;
    }
    sit(sender, { ...seat, received: seat.received + 1 });
    if (taken === "changed") {
      this.#tellOthers(sender, updateMessage(update));
      this.#changed();
    } else if (!document.hasUnwritten) this.#confirm();
  }

  #changed(): void {
    this.#changedSinceSave = true;
    const wait = Math.max(FIRST_WRITE_MS, this.#lastWrite + WRITE_SPACING_MS - Date.now());
    this.#writeTimer ??= setTimeout(() => this.#write(), wait);
  }

  // Everything here happens without waiting for anything, so the storage takes it as one, and the runtime holds the
  // messages back until it is written.
  #write(): void {
    if (this.#writeTimer) clearTimeout(this.#writeTimer);
    this.#writeTimer = null;
    if (!this.#document?.hasUnwritten) return;
    this.#store.writeDocument(this.#document.pack());
    this.#lastWrite = Date.now();
    if (!this.#store.unsaved) this.#store.unsaved = { at: Date.now() + SAVE_EVERY_MS, failures: 0 };
    this.#setAlarm();
    this.#confirm();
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
    this.#write();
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
    if (this.#store.unsaved?.failures) this.#tellOthers(undefined, savingMessage(false));
    if (this.#changedSinceSave) this.#store.unsaved = { at: Date.now() + SAVE_EVERY_MS, failures: 0 };
    else if (this.#store.unsaved) this.#store.unsaved = undefined;
    this.#setAlarm();
    return { outcome: "saved", updatedAt };
  }

  #tryLater(): void {
    const failures = (this.#store.unsaved?.failures ?? 0) + 1;
    const wait = Math.min(RETRY_MOST_MS, RETRY_FIRST_MS * 2 ** (failures - 1));
    this.#store.unsaved = { at: Date.now() + wait, failures };
    this.#setAlarm();
    if (failures === 1) this.#tellOthers(undefined, savingMessage(true));
  }

  #someoneLeft(socket: WebSocket): void {
    if (this.#connected().some((other) => other !== socket)) return;
    this.#write();
    const { unsaved } = this.#store;
    if (!unsaved || unsaved.failures > 0) return;
    // Through the alarm and not here: it happens even if the object dies now.
    this.#store.unsaved = { ...unsaved, at: Date.now() };
    this.#setAlarm();
  }

  // Whoever has been in for too long. What they sent is written first, so they know it is safe.
  #showOut(): void {
    const late = this.#connected().filter((socket) => seatOf(socket).until <= Date.now());
    if (late.length === 0) return;
    this.#write();
    for (const socket of late) bye(socket, CLOSE.stayOver);
  }

  #setAlarm(): void {
    const moments = this.#connected().map((socket) => seatOf(socket).until);
    const { unsaved } = this.#store;
    if (unsaved) moments.push(unsaved.at);
    if (moments.length > 0) this.#store.wakeBy(Math.min(...moments));
  }

  async #wipe(): Promise<void> {
    this.#life += 1;
    if (this.#writeTimer) clearTimeout(this.#writeTimer);
    this.#writeTimer = null;
    this.#document = undefined;
    for (const socket of this.#connected()) bye(socket, CLOSE.diagramDeleted);
    await this.#store.wipe();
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

const seatOf = (socket: WebSocket) => socket.deserializeAttachment() as Seat;
const sit = (socket: WebSocket, seat: Seat) => {
  socket.serializeAttachment(seat);
};
const bye = (socket: WebSocket, end: { code: number; reason: string }) => {
  socket.close(end.code, end.reason);
};
const refuse = (code: ErrorBody["error"], status: number) =>
  Response.json({ error: code } satisfies ErrorBody, { status });
