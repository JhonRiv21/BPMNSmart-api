import { DurableObject } from "cloudflare:workers";
import type { Env } from "../platform/config/env.ts";
import { CLOSE, MAX_CONNECTIONS, MAX_MESSAGE_BYTES } from "./limits.ts";

// One room per diagram. It only relays each binary message to the other connections. The sockets are accepted with the
// hibernation API: between messages the object can leave memory while they stay open, so nothing is kept in fields.
export class DiagramRoom extends DurableObject<Env> {
  override fetch(): Response {
    const { 0: client, 1: server } = new WebSocketPair();
    if (this.#connected().length >= MAX_CONNECTIONS) {
      // Let in only to be told why: a browser cannot read the answer of a refused upgrade.
      server.accept();
      server.close(CLOSE.roomFull.code, CLOSE.roomFull.reason);
    } else {
      this.ctx.acceptWebSocket(server);
    }
    return new Response(null, { status: 101, webSocket: client });
  }

  override webSocketMessage(sender: WebSocket, message: string | ArrayBuffer): void {
    if (typeof message === "string") {
      sender.close(CLOSE.unsupportedData.code, CLOSE.unsupportedData.reason);
      return;
    }
    if (message.byteLength > MAX_MESSAGE_BYTES) {
      sender.close(CLOSE.messageTooBig.code, CLOSE.messageTooBig.reason);
      return;
    }
    for (const peer of this.#connected()) if (peer !== sender) peer.send(message);
  }

  // The runtime does not answer the close of a hibernating socket: without this, whoever leaves waits for a timeout.
  override webSocketClose(socket: WebSocket, code: number, farewell: string): void {
    // Only these may be sent back; the rest are signs of the protocol, such as 1005, "no code was given".
    if (code === 1000 || (code >= 3000 && code <= 4999)) socket.close(code, farewell);
    else socket.close();
  }

  #connected(): WebSocket[] {
    return this.ctx.getWebSockets().filter((socket) => socket.readyState === WebSocket.OPEN);
  }
}
