import { git, tempRepo } from "../temp-repo.ts";

// A repo with the real hook enabled and a first commit.
export function hookRepo() {
  const repo = tempRepo([
    ".githooks/pre-commit",
    ".prettierrc.json",
    ".prettierignore",
    "eslint.config.js",
    "package.json",
    "scripts",
    "src",
    "docs/openapi",
    "progress/scenarios.json",
  ]);
  git(repo.dir, "add", ".");
  git(repo.dir, "commit", "-q", "-m", "base");
  git(repo.dir, "config", "core.hooksPath", ".githooks");
  const commit = (files: Record<string, string>) => {
    for (const [file, text] of Object.entries(files)) repo.write(file, text);
    git(repo.dir, "add", "-f", ...Object.keys(files));
    return git(repo.dir, "commit", "-q", "-m", "try");
  };
  return { ...repo, commit, head: () => git(repo.dir, "rev-parse", "HEAD").out.trim() };
}
