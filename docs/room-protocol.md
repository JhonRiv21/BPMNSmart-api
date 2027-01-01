# The room of a diagram

What a client and the room say to each other. The numbers and texts live in `src/rooms/limits.ts` and `src/rooms/messages.ts`.

## Getting in

1. `POST /diagrams/{id}/room-ticket`, with the session, answers `201 { "ticket": "…" }`. A ticket opens that room once, within 60 seconds.
2. `new WebSocket("…/rooms/{id}", ["bpmnsmart.v1", "ticket." + ticket])`. The room answers with `bpmnsmart.v1` alone.

Each connection takes a ticket of its own. When one fails before opening, a browser cannot know why: ask for another ticket, and that request tells it (401, 404, 503). Wait longer each time.

## Messages

Binary, one per WebSocket message, in the format of y-websocket: a type as a varUint, then its content, with the encodings of `lib0`.

| Type | Who | Content | Meaning |
|---|---|---|---|
| 0 | both | `y-protocols/sync`: step 1, step 2 or update | The document, in Yjs version 1 |
| 1 | both | varUint8Array, an update of `y-protocols/awareness` | Passed on to the others. The room keeps none |
| 3 | both | nothing | Asks the others for their awareness. The room sends it to them when someone comes in |
| 100 | room | varUint `n` | Of the changes (step 2 and updates) sent **through this connection**, the first `n` are safe |
| 101 | room | varUint: 1 or 0 | 1: the room cannot pass the document on to the database, and keeps trying. 0: it did |
| 102 | room | varUint `bytes`, varUint `most` | On coming in: what the document weighs, and the most it may. `bytes` is never less than the real figure and may be a little more |

On coming in the room sends 102, then its step 1 to whoever may edit, and 101 with a 1 if it is failing. The client sends its own step 1, and answers the one of the room with a step 2, which counts as a change even when it brings nothing.

**"Saved" is `n` equal to the changes sent through this connection.** It means that the room has them in its storage, where they outlive it. The count starts again with each connection: the synchronization sends whatever was left.

## Is anyone there?

The text `ping` is answered with the text `pong`. They are the only text there is, and the only message that does not wake the room up. Everything else does, and **the time a room is awake is what the free plan runs out of first** (D30). So, in the client:

- To know that the connection is alive, use `ping`, not awareness.
- `Awareness` of y-protocols sends its state again every 15 seconds, which would keep the room awake for as long as somebody has the diagram open, doing nothing. Do not send those renewals.
- Send cursors only when there is somebody else in the room.

## When the room closes

| Code | Reason | What to do |
|---|---|---|
| 1003 | `binary_only` | It sent text other than `ping`. A mistake of the client |
| 4001 | `message_too_big` | Over 2 MiB and 1 KiB, or over 16 KiB of awareness |
| 4002 | `room_full` | 50 connections. Try later |
| 4003 | `document_too_large` | The change would take the document over 2 MiB, and was not taken. Coming back with it ends the same way: first, something has to go |
| 4004 | `invalid_message` | It is not of the protocol. A mistake of the client |
| 4005 | `diagram_deleted` | Do not come back |
| 4006 | `room_restarted` | The room lost changes it had not confirmed. Come back: the synchronization sends them again |
| 4007 | `read_only` | It sent a change with a ticket that only lets it look |
| 4008 | `stay_over` | An hour inside. Ask for another ticket and come back |

Any other code is the network or the platform: come back, with another ticket.

## How often things happen

| What | When |
|---|---|
| A change reaches the others | At once |
| A change is written and confirmed | 0.3 seconds after it arrives, and never twice within 2 seconds |
| The document goes to Postgres | 20 seconds after the first change it does not have, and at once when the last connection leaves |
| If Postgres does not answer | Again after 5, 10, 20… seconds, up to 5 minutes |

`GET`, `PUT` and `DELETE` of a diagram's content go through its room too, with somebody in it or not. What `PUT` brings is one more change, which the connections receive.

## Known limit

The ticket travels in a header that Cloudflare does not hide from its logs. The log it writes for each request is off for that reason (`wrangler.jsonc`). Whoever can follow the live log of the account could still see one, which is good for one use and 60 seconds.
