// The fingerprint of the working tree: it changes when the content of any file git does not ignore changes. The work
// log stays out, so it can be written after the gate. A commit does not change it: it looks at content, not history.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";

export const LEFT_OUT = new Set(["progress/worklog.md"]);

export function treeHash(root = process.cwd()) {
  const files = execFileSync("git", ["ls-files", "--cached", "--others", "--exclude-standard"], {
    cwd: root,
    encoding: "utf8",
  })
    .split("\n")
    .filter((f) => f !== "" && !LEFT_OUT.has(f))
    .sort();
  const total = createHash("sha256");
  for (const file of [...new Set(files)]) {
    let content;
    try {
      content = readFileSync(path.join(root, file));
    } catch {
      continue; // deleted in the tree but still in the index
    }
    total.update(`${file}\0${createHash("sha256").update(content).digest("hex")}\n`);
  }
  return total.digest("hex");
}
