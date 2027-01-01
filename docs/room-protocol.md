# The room of a diagram

What a client and the room say to each other. The same numbers, for a program to read, are in `docs/room-protocol.json`, which is generated from the code with `npm run openapi:generate`.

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
| 101 | room | varUint: 0, 1 or 2 | 1: the database does not answer, and the room keeps trying. 2: the database does not take this document; the room keeps it and tries again only after another change. 0: it is there again |
| 102 | room | varUint `bytes`, varUint `most` | On coming in: what the document weighs, and the most it may. `bytes` is never less than the real figure, and may be more until the next whole copy. Over `most`, it is exact |

On coming in the room sends 102, then its step 1 to whoever may edit, and 101 if the database is failing. The client sends its own step 1, and answers the one of the room with a step 2, which counts as a change even when it brings nothing.

**"Saved" is `n` equal to the changes sent through this connection.** It means that the room has them in its storage, where they outlive it. The count starts again with each connection: the synchronization sends whatever was left.

**A change that arrives before another it depends on** counts, and is kept, but nobody gets it until the other arrives. The room keeps 64 KiB of those at most, and forgets them when they have waited for an hour. A client that sends its changes in order never leaves any for more than an instant.

## Is anyone there?

The text `ping` is answered with the text `pong`. **The platform answers it, without waking the room up.** They are the only text there is, and any other message does wake it. **The time a room is awake is what the free plan runs out of first** (D30). So, in the client:

- To know that the connection is alive, use `ping`, not awareness: every 30 seconds while the page is visible, and at once when it becomes visible again or the network comes back. Without a `pong` in 10 seconds, take the connection as lost. With the page hidden there is no need.
- `Awareness` of y-protocols sends its state again every 15 seconds, which would keep the room awake for as long as somebody has the diagram open, doing nothing. Do not send those renewals.
- Send cursors only when there is somebody else in the room.

## When the room closes

| Code | Reason | Come back? | Why |
|---|---|---|---|
| 1003 | `binary_only` | no | It sent text other than `ping`. A mistake of the client |
| 4001 | `message_too_big` | no | Over 2 MiB and 1 KiB, or over 16 KiB of awareness |
| 4002 | `room_full` | later | 50 connections |
| 4003 | `document_too_large` | no | The change would take the document over 2 MiB, and was not taken. Coming back with it ends the same way: first, something has to go. A document that is already over the limit takes whatever makes it smaller or only deletes |
| 4004 | `invalid_message` | no | It is not of the protocol. A mistake of the client |
| 4005 | `diagram_deleted` | no | The diagram no longer exists |
| 4006 | `room_restarted` | now | The room lost changes it had not confirmed: the synchronization sends them again |
| 4007 | `read_only` | no | It sent a change with a ticket that only lets it look |
| 4008 | `stay_over` | now | An hour inside |
| 4009 | `content_unreadable` | no | What is saved is not a Yjs document: there is nothing to draw until a `PUT` of a good document replaces it |
| 4010 | `too_often` | later | More than 60 connections came into the room within a minute |
| 4011 | `missing_changes` | now | Over 64 KiB of changes that depend on others the room does not have: the synchronization sends them all |

"now" and "later" are on its own and always with another ticket; "later", after a minute. "no": something has to change first.

Any other code is the network or the platform: come back, with another ticket.

## How often things happen

| What | When |
|---|---|
| A change reaches the others | At once |
| A change is written and confirmed | 0.3 seconds after it arrives, and never twice within 2 seconds. Only when the last connection leaves it does not wait |
| The document goes to Postgres | 20 seconds after the first change it does not have, and at once when the last connection leaves |
| If Postgres does not answer | Again after 5, 10, 20… seconds, up to 5 minutes |

`GET`, `PUT` and `DELETE` of a diagram's content go through its room too, with somebody in it or not. What `PUT` brings is one more change, which the connections receive.

What a `PUT` may answer, besides 200:

| Answer | Meaning |
|---|---|
| 413 `content_too_large` | Nothing changed |
| 422 `content_incomplete` | Over 64 KiB of it depends on changes that are not there. Nothing changed: send the whole document |
| 422 `content_refused` | The room took it, and the database does not take the document. Insisting is of no use |
| 429 `too_many_requests` | More than 12 within a minute through this diagram. Nothing changed. `Retry-After` has the seconds |
| 503 `service_unavailable` | The room **may have taken it**, and will pass it on. Sending it again is safe: what is already there is not joined twice |

It may take up to 2 seconds, for the spacing of the writes. A `GET` of something that is not a Yjs document answers 409 `content_unreadable`.

## Known limits

**Awareness is not checked.** Anyone in the room, also with a ticket to look, can publish the state of another client or take it away: names and cursors are not proof of who is there. It does not touch the document. Block B06, which brings the cursors, has to tie each connection to its client.

**Whoever never sends anything sees the close some 10 seconds late, but only locally.** It is the local runtime, without our code; on Cloudflare it took 138 ms. A client that sends its step 1 on coming in, as it should, sees it at once.

The ticket travels in a header that Cloudflare does not hide from its logs. The log it writes for each request is off for that reason (`wrangler.jsonc`). Whoever can follow the live log of the account could still see one, which is good for one use and 60 seconds.
