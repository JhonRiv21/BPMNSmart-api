# Platform probe: what it costs a room to wake up

What `npm run platform:probe -- --rooms` measured on Cloudflare (free plan) with the room of the API and no database behind, on 2027-01-01. Generated: run it again instead of editing it.

The documents are made of small objects, like a diagram. "Asleep" means that the object had left memory, so the event also paid for loading the document. "CPU" is what Cloudflare reported for that event. What encoding and saving cost is in the rows of the alarm.

| Document | What | Times | CPU, ms: median / worst | Cut off |
|---|---|---|---|---|
| 50 KB | The whole document arrives | 1 | 33 / 33 | — |
| 50 KB | A small change, and the room was asleep | 5 | 10 / 13 | — |
| 50 KB | A small change, and it was awake | 5 | 1 / 2 | — |
| 50 KB | Someone asks for the whole document | 5 | 6 / 7 | — |
| 50 KB | Time to save, and it was asleep | 5 | 16 / 19 | — |
| 50 KB | Time to save, and it was awake | 1 | 6 / 6 | — |
| 500 KB | The whole document arrives | 1 | 143 / 143 | — |
| 500 KB | A small change, and the room was asleep | 5 | 62 / 75 | — |
| 500 KB | A small change, and it was awake | 5 | 1 / 2 | — |
| 500 KB | Someone asks for the whole document | 5 | 32 / 36 | — |
| 500 KB | Time to save, and it was asleep | 5 | 68 / 120 | — |
| 500 KB | Time to save, and it was awake | 1 | 40 / 40 | — |
| 2000 KB | The whole document arrives | 1 | 195 / 195 | — |
| 2000 KB | A small change, and the room was asleep | 5 | 150 / 171 | — |
| 2000 KB | A small change, and it was awake | 5 | 5 / 7 | — |
| 2000 KB | Someone asks for the whole document | 5 | 72 / 93 | — |
| 2000 KB | Time to save, and it was asleep | 5 | 219 / 254 | — |

- 50 KB: 11 of 11 changes confirmed.
- 500 KB: 11 of 11 changes confirmed.
- 2000 KB: 11 of 11 changes confirmed.

## What was left behind

Nothing: the Worker was deleted with its rooms.
