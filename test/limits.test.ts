import { rmSync } from "node:fs";
import path from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { git, root, run, tempRepo } from "./temp-repo.ts";

const hook = (project: string, name: string, data: object) =>
  run(project, "node", [path.join(project, ".claude/hooks", name)], {
    input: JSON.stringify(data),
    env: { CLAUDE_PROJECT_DIR: project },
  });

describe("guard of shell commands", () => {
  const guard = (command: string) => hook(root, "bash-guard.mjs", { tool_name: "Bash", tool_input: { command } });

  it.each([
    "git push --force origin b01/x",
    "git push -f",
    "git push --force-with-lease",
    "git push origin +b01/x",
    "cd repo && git push origin --delete b01/x",
    "git push origin :b01/x",
    "git push --forc",
    'git push origin "+work"',
    "git push origin --delet b01/x",
    "git push -fd origin b01/x",
    'git push origin ":b01/x"',
    "git push --mirror",
    "GIT push --force",
    "git push \\\n  --force",
    "git commit --no-verif -m x",
    "git commit --no-veri -m x",
    "git push --no-verif origin b01/x",
    'git commit -m "a; b" "--no-verify"',
    'git commit -m "a; b" --amen',
    "git reset --har HEAD~1",
    "git -c core.hookspath=/dev/null commit -m x",
    "git -c CORE.HOOKSPATH=/dev/null commit -m x",
    "git config --local Core.HooksPath x",
    "chmod -x .githooks/pre-commit",
    "chmod 644 ./.githooks/*",
    "git update-index --chmod=-x .githooks/pre-push",
    "rm -rf .githooks",
    "git rm .githooks/pre-commit",
    "mv .githooks /tmp/x",
    "echo 'exit 0' > .githooks/pre-commit",
    "sed -i '' 's/1/0/' .githooks/pre-commit",
    "find .githooks -type f -delete",
    "cd .githooks && rm pre-commit",
    "sed -i '' /hooks/d .git/config",
    "git send-pack --force ../remote.git work",
    "git send-pack ../remote.git :work",
    "git config --remove-section core",
    "git config --remove-sec core",
    "git config --rename-section core other",
    "git config remove-section core",
    "git -c include.path=/tmp/x commit -m x",
    "git -c includeIf.gitdir:/.path=/tmp/x commit -m x",
    "echo 'exit 0' >| .githooks/pre-commit",
    "chmod -x .git*/pre-*",
    "git rebase -i HEAD~3",
    "git commit --amend -m x",
    "git reset --hard HEAD~1",
    "git branch -D b01/x",
    "git clean -fd",
    "git checkout -- .",
    "git stash drop",
    "git commit --no-verify -m x",
    "git commit -nm x",
    "git -c core.hooksPath=/dev/null commit -m x",
    "rm -rf .git/claude-sessions",
    "cat .env",
    "cat .env.platform",
    "cp .env.platform /tmp/x",
    "grep -c . ./.env.platform",
    "cat .dev.vars",
    "grep URL ./.dev.vars",
    "cp .dev.vars.production /tmp/x",
    "printenv",
    "npx wrangler deploy",
    "npx wrangler secret put DATABASE_URL",
    "npx wrangler dev --remote",
    "npx supabase link --project-ref x",
    "npx supabase db push",
    "npx supabase db reset --linked",
    "npx supabase stop --all",
    "docker system prune -af",
    "docker stop another-postgres-1",
    "docker rm -f supabase_db_another",
    "gh pr merge 12",
  ])("stops: %s", (command) => {
    const { status, err } = guard(command);
    expect(status).toBe(2);
    expect(err).toMatch(/^BLOCKED\. /);
  });

  it.each([
    "git push origin b01/x",
    "git push -u origin b01/fix-delete",
    "git commit -m 'add the rooms'",
    "git add -A && git commit -q -m x",
    "git log --oneline -n 5",
    "git stash",
    "cat .dev.vars.example",
    "cat .githooks/pre-commit",
    "cat .env.platform.example",
    "git config user.name",
    "git config --remove-all x.y",
    "chmod +x scripts/x.mjs",
    "ls .git*",
    "git add .githooks/pre-commit",
    "git push --follow-tags origin b01/x",
    "git push --dry-run origin b01/x",
    "git commit --message 'verify the force of a delete'",
    "git reset --soft HEAD~1",
    "npm run gate",
    "npx wrangler deploy --dry-run",
    "npx supabase db start",
    "docker stop supabase_db_bpmnsmart-api",
    "docker ps",
  ])("lets through: %s", (command) => {
    const { status, err } = guard(command);
    expect(err).toBe("");
    expect(status).toBe(0);
  });
});

describe("pre-push", () => {
  let repo: ReturnType<typeof tempRepo>;
  const commit = (text: string, ...flags: string[]) => {
    repo.write("a.txt", text);
    git(repo.dir, "add", "a.txt");
    expect(git(repo.dir, "commit", "-q", ...flags, "-m", text).status).toBe(0);
  };
  const push = (...args: string[]) => git(repo.dir, "push", "-q", ...args);
  const remote = () => git(repo.dir, "ls-remote", "origin", "refs/heads/work").out.slice(0, 40);

  beforeAll(() => {
    repo = tempRepo([".githooks/pre-push"]);
    git(repo.dir, "init", "-q", "--bare", "logs/remote.git");
    git(repo.dir, "remote", "add", "origin", path.join(repo.dir, "logs/remote.git"));
    git(repo.dir, "config", "core.hooksPath", ".githooks");
    commit("one");
  });
  afterAll(() => repo.remove());

  it("lets normal pushes through", () => {
    expect(push("origin", "work").status).toBe(0);
    commit("two");
    expect(push("origin", "work").status).toBe(0);
    expect(remote()).toBe(git(repo.dir, "rev-parse", "HEAD").out.trim());
  });

  it("rejects a forced push of a rewritten history", () => {
    const before = remote();
    commit("two, rewritten", "--amend");
    const { status, err } = push("--force", "origin", "work");
    expect(status).not.toBe(0);
    expect(err).toContain("does not continue what the remote has");
    expect(remote()).toBe(before);
  });

  it("rejects deleting a branch on the remote", () => {
    expect(push("origin", "--delete", "work").err).toContain("not deleted on the remote");
    expect(remote()).not.toBe("");
  });
});

describe("stop hook", () => {
  let repo: ReturnType<typeof tempRepo>;
  const session = { session_id: "s1" };
  const stop = (id = "s1") => hook(repo.dir, "stop.mjs", { session_id: id }).status;
  const track = (event: string, tool: string, tool_input: object) =>
    expect(
      hook(repo.dir, "track.mjs", {
        ...session,
        hook_event_name: event,
        tool_name: tool,
        tool_input,
        tool_use_id: "c1",
      }).status,
    ).toBe(0);
  const edit = (file: string, text: string) => {
    repo.write(file, text);
    track("PostToolUse", "Write", { file_path: path.join(repo.dir, file) });
  };
  const bash = (action: () => void, tool_input = {}) => {
    track("PreToolUse", "Bash", tool_input);
    action();
    track("PostToolUse", "Bash", tool_input);
  };
  const gate = (green: boolean, mode = "full") => {
    const code = `import { treeHash } from "./scripts/lib/tree-hash.mjs"; process.stdout.write(treeHash());`;
    const { out: treeHash } = run(repo.dir, "node", ["--input-type=module", "-e", code]);
    repo.write("logs/gate-last.json", JSON.stringify({ green, mode, treeHash }));
  };
  const log = (line: string) => repo.write("progress/worklog.md", `# Work log\n\n- something\n${line}\n`);

  beforeEach(() => {
    repo?.remove();
    repo = tempRepo([".claude/hooks", "scripts/lib/tree-hash.mjs"]);
    repo.write("src/a.ts", "1");
  });
  afterAll(() => repo.remove());

  it("lets a session that changed nothing stop, whatever others changed meanwhile", () => {
    expect(stop()).toBe(0);
    repo.write("src/a.ts", "2");
    bash(() => undefined);
    edit("progress/worklog.md", "# Work log\n");
    edit("logs/x.txt", "x");
    expect(stop()).toBe(0);
  });

  it("asks for the gate after an edit, after a command that writes and after one left in the background", () => {
    edit("src/a.ts", "2");
    expect(stop()).toBe(2);
    expect(stop("another")).toBe(0);
    gate(true);
    expect(stop()).toBe(0);
    bash(() => repo.write("src/a.ts", "3"));
    expect(stop()).toBe(2);
    gate(true);
    bash(() => undefined, { run_in_background: true });
    expect(stop()).toBe(0);
    repo.write("src/a.ts", "4");
    expect(stop()).toBe(2);
  });

  it("does not take a red gate, a quick one or one from before the last change", () => {
    edit("src/a.ts", "2");
    gate(false);
    expect(stop()).toBe(2);
    gate(true, "quick");
    expect(stop()).toBe(2);
    gate(true);
    edit("src/a.ts", "3");
    expect(stop()).toBe(2);
  });

  it("lets it stop with a PAUSA: line that gives a reason, once per state of the tree", () => {
    edit("src/a.ts", "2");
    for (const reason of ["later", "....................", "aaaa aaaa aaaa aaaa aaaa", "1234 5678 9012 3456 7890"]) {
      log(`PAUSA: ${reason}`);
      expect(stop(), reason).toBe(2);
    }
    log("PAUSA: the shape of the invitation is not decided");
    expect(stop()).toBe(0);
    expect(hook(repo.dir, "session-start.mjs", session).out).toContain("the shape of the invitation");
    edit("src/a.ts", "3");
    expect(stop()).toBe(2);
  });

  it("deleting the record of the session does not let it out", () => {
    edit("src/a.ts", "2");
    rmSync(path.join(repo.dir, ".git/claude-sessions/s1.json"));
    expect(stop()).toBe(2);
  });
});
