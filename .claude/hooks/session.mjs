// What the hooks share: what Claude Code hands them, and where the tracker notes whether a session changed this repo.
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import path from "node:path";

export const project = process.env.CLAUDE_PROJECT_DIR ?? process.cwd();

export async function input() {
  let text = "";
  for await (const chunk of process.stdin) text += chunk;
  try {
    return JSON.parse(text || "{}");
  } catch {
    return {};
  }
}

export function readJson(file) {
  try {
    return JSON.parse(readFileSync(file, "utf8"));
  } catch {
    return null;
  }
}

export function lastLogLine() {
  try {
    return readFileSync(path.join(project, "progress/worklog.md"), "utf8").trim().split("\n").at(-1) ?? "";
  } catch {
    return "";
  }
}

const safe = (id, fallback) => String(id ?? fallback).replace(/[^A-Za-z0-9_-]/g, "");

// Inside git's own folder: out of the tree and of logs/, which gets cleaned. The folder of a session exists from its
// first call on, so a folder without its record means that the record was deleted.
export function placesOf(data) {
  const gitDir = execFileSync("git", ["rev-parse", "--absolute-git-dir"], { cwd: project, encoding: "utf8" }).trim();
  const folder = path.join(gitDir, "claude-sessions", safe(data.session_id, "no-id"));
  return { folder, record: `${folder}.json`, call: path.join(folder, `${safe(data.tool_use_id, "no-call")}.json`) };
}
