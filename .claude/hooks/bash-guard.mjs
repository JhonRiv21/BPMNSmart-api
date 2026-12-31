#!/usr/bin/env node
// Before every shell command. What is stopped here cannot be undone or is someone else's decision; each rule says what
// to do instead. It reads the command as text, so one that only mentions these words is stopped too: write such text
// with the file tools, not through the shell.
import { input } from "./session.mjs";

const git = (rest) => String.raw`\bgit\b[^|;&\n]*` + rest;
const READER = String.raw`\b(?:cat|less|more|head|tail|bat|grep|rg|awk|sed|cut|sort|strings|xxd|od|nl|tac|open|code|vim?|nano|cp|mv|scp|base64|source|tee|diff|wc)\b`;

const RULES = [
  [
    git(String.raw`\bpush\b[^|;&\n]*(?:\s--force\b|\s--force-with-lease\b|\s-[a-zA-Z]*f[a-zA-Z]*\b|\s\+[\w/.-]+)`),
    "Forced push: it overwrites what the remote already has.",
    "Push normally; if it is rejected, bring the remote changes in and resolve them.",
  ],
  [
    git(String.raw`\bpush\b[^|;&\n]*(?:\s--delete\b|\s-d\b|\s--mirror\b|\s--prune\b|\s:[\w/.-]+)`),
    "Deleting a branch on the remote.",
    "That is the owner's call.",
  ],
  [
    [
      git(String.raw`\b(?:rebase|filter-branch|filter-repo)\b`),
      git(String.raw`\bcommit\b[^|;&\n]*--amend\b`),
      git(String.raw`\breset\b[^|;&\n]*--hard\b`),
      git(String.raw`\b(?:update-ref\s+-d|reflog\s+(?:expire|delete)|branch\s+-D|gc\b[^|;&\n]*--prune)`),
    ].join("|"),
    "Rewriting or deleting history.",
    "Fix it with a new commit.",
  ],
  [
    git(
      String.raw`\b(?:clean\b[^|;&\n]*\s-[a-zA-Z]*f|checkout\s+(?:--\s+)?\.(?:\s|$)|restore\b[^|;&\n]*\s\.(?:\s|$)|stash\s+(?:drop|clear))`,
    ),
    "Discarding uncommitted work.",
    "Commit what is worth keeping and revert the rest file by file.",
  ],
  [
    String.raw`--no-verify\b|core\.hooksPath|` + git(String.raw`\bcommit\b[^|;&\n]*\s-[a-zA-Z]*n[a-zA-Z]*\b`),
    "Skipping or changing the git hooks.",
    "Fix what the hook rejects. `npm run hooks:install` is the only way to enable them.",
  ],
  [
    "claude-sessions",
    "Touching what the tracker noted about the sessions: it decides whether the gate is asked for.",
    "To stop over a doubt or a blocker, write a PAUSA: line in progress/worklog.md.",
  ],
  [
    READER + String.raw`[^|;&\n]*(?:^|[\s"'=/])\.(?:env|dev\.vars)(?!\.example\b)(?:\.[\w.-]+)?(?=$|[\s"'|;&)])`,
    "Reading or copying a file of secrets.",
    "The names are in .dev.vars.example; `npm run dev:up` writes the local values.",
  ],
  [
    String.raw`\b(?:printenv|export\s+-p)\b|(?:^|[;&|]\s*)env\s*(?:$|[|;&>])`,
    "Printing the whole environment: it shows secrets.",
    "Look the variable up in .dev.vars.example.",
  ],
  [
    String.raw`\bwrangler\s+(?:login|deploy(?![^|;&\n]*--dry-run)|versions|rollback|delete|secret|tail|hyperdrive)\b|\bwrangler\b[^|;&\n]*\s--remote\b`,
    "Touching the Cloudflare account.",
    "Deploying and its secrets are the owner's call; everything here runs locally.",
  ],
  [
    String.raw`\bsupabase\s+(?:login|link|projects|secrets|db\s+push)\b|\bsupabase\b[^|;&\n]*\s(?:--linked|--db-url)\b`,
    "Touching a hosted Supabase project.",
    "Work on the local database; the hosted one is the owner's call.",
  ],
  [
    String.raw`\bsupabase\s+stop\b[^|;&\n]*\s--all\b|\bdocker\s+(?:system|volume|container|image|network|builder)\s+prune\b`,
    "A general clean-up: it reaches what belongs to other projects.",
    "Use `npm run dev:down`, which only touches this repo's own.",
  ],
  [
    String.raw`\bdocker\s+(?:container\s+)?(?:stop|rm|kill|restart|pause|rmi|volume\s+rm|network\s+rm)\s+(?:-\S+\s+)*(?!(?:supabase_\w+_)?bpmnsmart-api)\S`,
    "Stopping or deleting containers, volumes or networks that are not this repo's.",
    "Only the ones of bpmnsmart-api are touched; `npm run dev:down` is there for that.",
  ],
  [String.raw`\bgh\s+pr\s+(?:merge|review)\b`, "Approving or merging a pull request.", "A person does that."],
].map(([pattern, what, instead]) => [new RegExp(pattern), what, instead]);

const command = String((await input()).tool_input?.command ?? "");
for (const [pattern, what, instead] of RULES)
  if (pattern.test(command)) {
    console.error(`BLOCKED. ${what} ${instead}`);
    process.exit(2);
  }
