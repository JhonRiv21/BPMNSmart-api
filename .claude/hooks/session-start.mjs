#!/usr/bin/env node
// When a session starts, resumes or is compacted: says where the work stands.
import { lastLogLine } from "./session.mjs";

const last = lastLogLine();
const pause = last.startsWith("PAUSA:") ? ` The previous session stopped like this → ${last}` : "";
console.log(`BPMNSmart API: what is left is in \`npm run progress\` and in progress/worklog.md.${pause}`);
