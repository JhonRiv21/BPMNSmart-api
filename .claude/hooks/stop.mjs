#!/usr/bin/env node
// When the turn ends. A session that changed the repo stops in one of two ways:
//   1. `npm run gate` passed after the last change;
//   2. the last line of progress/worklog.md starts with "PAUSA:" and gives the reason. The same line does not work
//      twice once the tree changed again.
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { treeHash } from "../../scripts/lib/tree-hash.mjs";
import { input, lastLogLine, placesOf, project, readJson } from "./session.mjs";

const { folder, record } = placesOf(await input());
const noted = readJson(record);
const recordDeleted = noted === null && existsSync(folder);
if (!recordDeleted && noted?.touched !== true) process.exit(0);

const tree = treeHash(project);
const gate = readJson(path.join(project, "logs/gate-last.json"));
if (gate?.green === true && gate.mode === "full" && gate.treeHash === tree) process.exit(0);

const last = lastLogLine();
const reason = last.startsWith("PAUSA:") ? last.slice(6).trim() : "";
const words = new Set(reason.toLowerCase().match(/\p{L}{2,}/gu));
if (reason.length >= 20 && words.size >= 4) {
  const file = path.join(project, "logs/pauses.json");
  const used = readJson(file) ?? {};
  if (used[last] === undefined || used[last] === tree) {
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, JSON.stringify({ ...used, [last]: tree }));
    process.exit(0);
  }
}

console.error(
  [
    "The work cannot be declared finished: the repo changed and has no full green gate after the last change.",
    "If you are done: run `npm run gate` and fix what fails.",
    "If you stop over a doubt or a blocker: write the reason in progress/worklog.md, on a new last line starting with «PAUSA:» (at least four different words).",
  ].join("\n"),
);
process.exit(2);
