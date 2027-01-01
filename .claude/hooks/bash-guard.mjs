#!/usr/bin/env node
// Before every shell command. What is stopped here cannot be undone or is someone else's decision; each rule says what
// to do instead. It reads the command as text, so one that only mentions these words is stopped too: write such text
// with the file tools, not through the shell.
import { input } from "./session.mjs";

const git = (rest) => String.raw`\b[gG][iI][tT]\b[^|;&\n]*` + rest;
const READER = String.raw`\b(?:cat|less|more|head|tail|bat|grep|rg|awk|sed|cut|sort|strings|xxd|od|nl|tac|open|code|vim?|nano|cp|mv|scp|base64|source|tee|diff|wc)\b`;

// The hooks and what enables them, also through a wildcard such as .git*/pre-commit.
const HOOKS = String.raw`\.githooks\b|\.git/config\b|\.gith?\w*[*?[]`;

const RULES = [
  [
    git(String.raw`\bsend-pack\b`),
    "Pushing behind the back of the hooks: send-pack runs none of them.",
    "Use git push.",
  ],
  [
    git(String.raw`\bpush\b[^|;&\n]*(?:\s--for[\w-]*|\s-[a-zA-Z]*f[a-zA-Z]*\b|\s\+\S)`),
    "Forced push: it overwrites what the remote already has.",
    "Push normally; if it is rejected, bring the remote changes in and resolve them.",
  ],
  [
    git(String.raw`\bpush\b[^|;&\n]*(?:\s--de?l?e?t?e?(?=\s|$)|\s-[a-zA-Z]*d[a-zA-Z]*\b|\s--m\w*|\s--pru\w*|\s:\S)`),
    "Deleting a branch on the remote.",
    "That is the owner's call.",
  ],
  [
    [
      git(String.raw`\b(?:rebase|filter-branch|filter-repo)\b`),
      git(String.raw`\bcommit\b[^|;&\n]*\s--am\w*`),
      git(String.raw`\breset\b[^|;&\n]*\s--ha?r?d?(?=\s|$)`),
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
    String.raw`--no-v\w*|[cC][oO][rR][eE]\.[hH][oO][oO][kK][sS][pP][aA][tT][hH]|` +
      git(String.raw`\bcommit\b[^|;&\n]*\s-[a-zA-Z]*n[a-zA-Z]*\b`) +
      // A whole section of the configuration, or another file of it, takes the hooks along.
      "|" +
      git(String.raw`\bconfig\b[^|;&\n]*\s(?:--remove-s\w*|--ren[\w-]*|remove-section|rename-section)(?=\s|$)`) +
      String.raw`|\b[iI][nN][cC][lL][uU][dD][eE](?:[iI][fF]\S*)?\.[pP][aA][tT][hH]\b`,
    "Skipping or changing the git hooks.",
    "Fix what the hook rejects. `npm run hooks:install` is the only way to enable them.",
  ],
  [
    [
      String.raw`\b(?:chmod|chflags|rm|rmdir|unlink|mv|cp|ln|tee|truncate|install|dd|touch|perl)\b[^|;&\n]*(?:${HOOKS})`,
      String.raw`\bsed\b[^|;&\n]*\s-[a-zA-Z]*i[^|;&\n]*(?:${HOOKS})`,
      String.raw`\bfind\b[^|;&\n]*(?:${HOOKS})[^|;&\n]*\s-(?:delete|exec)`,
      String.raw`>\|?\s*\S*(?:${HOOKS})|\bcd\s+\S*\.githooks\b`,
    ].join("|"),
    "Switching off, deleting or rewriting the git hooks from the shell.",
    "Change a hook with the file tools, together with its test.",
  ],
  [
    "claude-sessions",
    "Touching what the tracker noted about the sessions: it decides whether the gate is asked for.",
    "To stop over a doubt or a blocker, write a PAUSA: line in progress/worklog.md.",
  ],
  [
    READER +
      String.raw`[^|;&\n]*(?:^|[\s"'=/])\.(?:env(?!\.platform\.example\b)|dev\.vars)(?!\.example\b)(?:\.[\w.-]+)?(?=$|[\s"'|;&)])`,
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

// What the shell will see: lines joined, quotes gone, and what they held kept from looking like the end of a command.
const asRead = (text) =>
  text
    .replace(/\\\n/g, " ")
    .replace(/"[^"]*"|'[^']*'/g, (quoted) => quoted.slice(1, -1).replace(/[|;&\n]/g, " "))
    .replace(/\\/g, "");

const command = String((await input()).tool_input?.command ?? "");
for (const [pattern, what, instead] of RULES)
  if (pattern.test(command) || pattern.test(asRead(command))) {
    console.error(`BLOCKED. ${what} ${instead}`);
    process.exit(2);
  }
