#!/usr/bin/env node
// Where the work stands, in a few lines: the scenarios of this repo, the last gate and the last line of the work log.
import { existsSync, readFileSync } from "node:fs";
import { treeHash } from "./lib/tree-hash.mjs";

const started = Date.now();
const readJson = (file) => (existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : null);
const list = readJson("progress/scenarios.json");
if (!list) {
  console.log("ERROR progress: progress/scenarios.json does not exist; run npm run scenarios:sync");
  process.exit(1);
}
const mine = list.scenarios.filter((s) => s.repos.includes("api"));
const built = new Set(readJson("progress/built.json")?.built ?? []);
console.log(`Scenarios of the API: ${mine.length} · built ${mine.filter((s) => built.has(s.id)).length}`);

const stories = Map.groupBy(mine, (s) => s.story);
const cells = [...stories].map(([story, all]) => `${story} ${all.filter((s) => built.has(s.id)).length}/${all.length}`);
for (let i = 0; i < cells.length; i += 8) console.log(`  ${cells.slice(i, i + 8).join("  ")}`);
const next = mine.filter((s) => !built.has(s.id));
for (const s of next.slice(0, 5)) console.log(`  to build: ${s.id} ${s.title}`);

const gate = readJson("logs/gate-last.json");
const current = gate?.treeHash === treeHash() ? "" : ", and the code changed since";
console.log(gate ? `Last gate: ${gate.mode} ${gate.green ? "green" : "red"}${current}` : "Last gate: none here yet");
const last = existsSync("progress/worklog.md")
  ? readFileSync("progress/worklog.md", "utf8").trim().split("\n").at(-1)
  : "";
if (last) console.log(`Work log: ${last.slice(0, 200)}`);
console.log(`(${((Date.now() - started) / 1000).toFixed(1)}s)`);
