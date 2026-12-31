import { DurableObject } from "cloudflare:workers";
import type { Env } from "../platform/config/env.ts";

const UNSUPPORTED_DATA = 1003;

// One room per diagram. It only relays each binary message to the other connections. The sockets are accepted with the
// hibernation API: between messages the object can leave memory while they stay open, so nothing is kept in fields.
export class DiagramRoom extends DurableObject<Env> {
  override fetch(): Response {
    const { 0: client, 1: server } = new WebSocketPair();
    this.ctx.acceptWebSocket(server);
    return new Response(null, { status: 101, webSocket: client });
  }

  override webSocketMessage(sender: WebSocket, message: string | ArrayBuffer): void {
    if (typeof message === "string") {
      sender.close(UNSUPPORTED_DATA, "binary_only");
      return;
    }
    for (const peer of this.ctx.getWebSockets())
      if (peer !== sender && peer.readyState === WebSocket.OPEN) peer.send(message);
  }

  // The runtime does not answer the close of a hibernating socket: without this, whoever leaves waits for a timeout.
  override webSocketClose(socket: WebSocket): void {
    socket.close();
  }
}
