#!/usr/bin/env node
// The list of scenarios comes from the user stories, which live in a private folder next to this repo.
//   scenarios.mjs sync  → copies the list to progress/scenarios.json
//   scenarios.mjs check → fails when the copy is not the list. Without that folder (a clean clone, CI) it only checks
//                         that the copy can be read.
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";

const SOURCE = path.join(process.env.BPMNSMART_HARNESS_DIR ?? "../bpmnsmart-harness", "escenarios.json");
const COPY = "progress/scenarios.json";
const started = Date.now();
const took = () => `(${((Date.now() - started) / 1000).toFixed(1)}s)`;
const fail = (message) => {
  console.log(`ERROR scenarios: ${message}`);
  process.exit(1);
};

const order = process.argv[2];
if (order === "sync") {
  if (!existsSync(SOURCE)) fail(`the list is not at ${SOURCE} (BPMNSMART_HARNESS_DIR)`);
  const text = readFileSync(SOURCE, "utf8");
  writeFileSync(COPY, text);
  console.log(`scenarios: ${JSON.parse(text).scenarios.length} → ${COPY} ${took()}`);
} else if (order === "check") {
  if (!existsSync(COPY)) fail(`${COPY} does not exist; run npm run scenarios:sync`);
  const copy = readFileSync(COPY, "utf8");
  if (existsSync(SOURCE) && readFileSync(SOURCE, "utf8") !== copy)
    fail(`${COPY} is not the list of the stories: it was edited by hand, or npm run scenarios:sync is due`);
  let total;
  try {
    total = JSON.parse(copy).scenarios.length;
  } catch {
    fail(`${COPY} cannot be read`);
  }
  console.log(
    `scenarios: ${total}, ${existsSync(SOURCE) ? "the same as the stories" : "without the stories to compare with"} ${took()}`,
  );
} else {
  console.log("usage: scenarios.mjs sync|check");
  process.exit(1);
}
