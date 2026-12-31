#!/usr/bin/env node
// Before and after each call that can write: notes whether this session changed the repo, so the stop hook asks for
// the gate only then, and not for what another session or a person did meanwhile.
//   Edit, Write…: the file written, unless git ignores it or it is the work log.
//   Bash: the fingerprint of the tree before the call against the one after. A command left in the background may
//   change things once the call has returned, so it always counts.
import { execFileSync } from "node:child_process";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { LEFT_OUT, treeHash } from "../../scripts/lib/tree-hash.mjs";
import { input, placesOf, project, readJson } from "./session.mjs";

const data = await input();
const { folder, record, call } = placesOf(data);
const tool = data.tool_name;
const before = data.hook_event_name === "PreToolUse";

function note(changed) {
  const touched = changed || readJson(record)?.touched === true;
  mkdirSync(folder, { recursive: true });
  writeFileSync(record, JSON.stringify({ touched }));
}

function isWork(file) {
  const relative = path.relative(project, path.resolve(project, file));
  if (relative.startsWith("..") || LEFT_OUT.has(relative)) return false;
  try {
    execFileSync("git", ["check-ignore", "-q", relative], { cwd: project, stdio: "ignore" });
    return false;
  } catch {
    return true;
  }
}

if (tool === "Bash") {
  if (data.tool_input?.run_in_background === true) note(true);
  else if (before) {
    note(false);
    writeFileSync(call, JSON.stringify({ tree: treeHash(project) }));
  } else {
    const tree = readJson(call)?.tree;
    rmSync(call, { force: true });
    note(tree !== treeHash(project));
  }
} else if (!before) {
  const file = data.tool_input?.file_path ?? data.tool_input?.notebook_path;
  note(typeof file === "string" && isWork(file));
}
