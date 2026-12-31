import { spawnSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import path from "node:path";

export const root = path.resolve(import.meta.dirname, "..");

export function run(cwd: string, command: string, args: string[], options: { env?: object; input?: string } = {}) {
  const env = {
    ...process.env,
    GIT_AUTHOR_NAME: "t",
    GIT_AUTHOR_EMAIL: "t@example.invalid",
    GIT_COMMITTER_NAME: "t",
    GIT_COMMITTER_EMAIL: "t@example.invalid",
    ...options.env,
  };
  const r = spawnSync(command, args, { cwd, encoding: "utf8", env, input: options.input ?? "" });
  return { status: r.status, out: r.stdout, err: r.stderr, all: `${r.stdout}\n${r.stderr}` };
}
export const git = (cwd: string, ...args: string[]) => run(cwd, "git", args);

// A small repo that borrows files of this one, to try hooks and scripts without touching it. It goes under logs/,
// which git ignores and Docker can mount.
export function tempRepo(files: string[]) {
  const base = path.join(root, "logs", "tmp");
  mkdirSync(base, { recursive: true });
  const dir = mkdtempSync(path.join(base, "repo-"));
  const write = (file: string, text: string) => {
    mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
    writeFileSync(path.join(dir, file), text);
  };
  symlinkSync(path.join(root, "node_modules"), path.join(dir, "node_modules"));
  for (const file of files) {
    mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
    cpSync(path.join(root, file), path.join(dir, file), { recursive: true });
  }
  write(".gitignore", "node_modules\nlogs/\n");
  git(dir, "init", "-q", "-b", "work");
  return { dir, write, remove: () => rmSync(dir, { recursive: true, force: true }) };
}
