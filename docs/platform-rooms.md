# Platform probe: what it costs a room to wake up

What `npm run platform:probe -- --rooms` measured on Cloudflare (free plan) with the room of the API and no database behind, on 2027-01-01. Generated: run it again instead of editing it.

The documents are made of small objects, like a diagram. "Asleep" means that the object had left memory, so the event also paid for loading the document. "CPU" is what Cloudflare reported for that event. What encoding and saving cost is in the rows of the alarm.

| Document | What | Times | CPU, ms: median / worst | Cut off |
|---|---|---|---|---|
| 50 KB | The whole document arrives | 1 | 33 / 33 | — |
| 50 KB | A small change, and the room was asleep | 5 | 9 / 13 | — |
| 50 KB | A small change, and it was awake | 5 | 1 / 2 | — |
| 50 KB | Someone asks for the whole document | 5 | 5 / 8 | — |
| 50 KB | Time to save, and it was asleep | 5 | 15 / 26 | — |
| 50 KB | Time to save, and it was awake | 1 | 8 / 8 | — |
| 500 KB | The whole document arrives | 1 | 118 / 118 | — |
| 500 KB | A small change, and the room was asleep | 5 | 47 / 73 | — |
| 500 KB | A small change, and it was awake | 5 | 2 / 2 | — |
| 500 KB | Someone asks for the whole document | 5 | 36 / 42 | — |
| 500 KB | Time to save, and it was asleep | 5 | 59 / 110 | — |
| 500 KB | Time to save, and it was awake | 1 | 9 / 9 | — |
| 2000 KB | The whole document arrives | 1 | 277 / 277 | — |
| 2000 KB | A small change, and the room was asleep | 5 | 151 / 278 | — |
| 2000 KB | A small change, and it was awake | 5 | 5 / 5 | — |
| 2000 KB | Someone asks for the whole document | 5 | 101 / 114 | — |
| 2000 KB | Time to save, and it was asleep | 5 | 210 / 396 | — |
| 2000 KB | Time to save, and it was awake | 1 | 51 / 51 | — |

- 50 KB: 11 of 11 changes confirmed.
- 500 KB: 11 of 11 changes confirmed.
- 2000 KB: 11 of 11 changes confirmed.
- whoever never sent anything saw the close in 138 ms.

## What was left behind

Nothing: the Worker was deleted with its rooms.
