#!/usr/bin/env node
// Secret scan with TruffleHog, pinned by digest and run through Docker so no machine-wide install is touched.
//   secrets.mjs staged → what is about to be committed (pre-commit)
//   secrets.mjs repo   → the whole git history plus the working tree (gate)
// Verification is off: checking a candidate means sending it to its provider, and nothing found here goes out. Every
// detection counts. --fail-on-scan-errors goes with --fail: with --fail alone, a scan that could not read the
// commits comes out clean. The report (logs/reports/trufflehog.json) never holds the value of a key.
// A key that was found is rotated, always; deleting it from the code is not enough.
import { execFileSync, spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";

const IMAGE =
  "trufflesecurity/trufflehog:3.100.1@sha256:9c7a8325d43a4af2960d3f21d61a08981d8a1bf0542e007efa2e47097e386452";
const FLAGS = ["--no-verification", "--no-update", "--fail", "--fail-on-scan-errors", "--json"];
const ENV_FILE = /(^|\/)\.(?:env|dev\.vars)(?!(?:\.platform)?\.example$)(\.|$)/;
const WITH_VALUE = ["Raw", "RawV2", "SecretParts", "StructuredData", "ExtraData", "Redacted"];

// Keys of Supabase, which TruffleHog does not know: the secret one, and the old one, a JWT for the role that skips row
// security. Both open the whole database.
const SECRET_KEY = /\bsb_secret_[A-Za-z0-9_-]{16,}/;
const JWT = /\beyJ[A-Za-z0-9_-]{8,}\.(eyJ[A-Za-z0-9_-]{8,})\.[A-Za-z0-9_-]{8,}/g;
const isServiceRole = (payload) => {
  try {
    return JSON.parse(Buffer.from(payload, "base64url").toString("utf8")).role === "service_role";
  } catch {
    return false;
  }
};
const holdsSupabaseKey = (line) =>
  SECRET_KEY.test(line) || [...line.matchAll(JWT)].some(([, payload]) => isServiceRole(payload));

const inFile = (name, text) =>
  text
    .split("\n")
    .flatMap((line, i) => (holdsSupabaseKey(line) ? [`${name}:${i + 1} looks like a secret (Supabase)`] : []));

// Every line any commit added, whether or not it is still there.
function inHistory() {
  let place = "";
  const found = [];
  for (const line of git(["log", "--all", "-p", "-U0", "--no-color", "--no-ext-diff", "--format=commit %h"]).split(
    "\n",
  )) {
    if (line.startsWith("commit ")) place = line;
    else if (line.startsWith("+++ ")) place = `${place.split(" in ")[0]} in ${line.slice(6)}`;
    else if (line.startsWith("+") && holdsSupabaseKey(line)) found.push(`${place} looks like a secret (Supabase)`);
  }
  return found;
}

const mode = process.argv[2];
const root = process.cwd();
const git = (args) => execFileSync("git", args, { encoding: "utf8", maxBuffer: 512 * 1024 * 1024 });
const lines = (text) => text.split("\n").filter(Boolean);

// One TruffleHog run. Returns its findings and whether the scan itself worked.
function scan(args, mount) {
  const r = spawnSync("docker", ["run", "--rm", "-v", `${mount}:ro`, IMAGE, ...args, ...FLAGS], {
    encoding: "utf8",
    maxBuffer: 256 * 1024 * 1024,
  });
  const findings = lines(r.stdout ?? "")
    .map((l) => {
      try {
        return JSON.parse(l);
      } catch {
        return null;
      }
    })
    .filter((f) => f?.DetectorName);
  // 0 = clean, 183 = secrets found. Anything else is a scan that did not run: never treated as clean.
  const failed = r.error || ![0, 183].includes(r.status ?? 1);
  const reason = failed
    ? lines(`${r.error?.message ?? ""}\n${r.stderr ?? ""}`)
        .at(-1)
        ?.slice(0, 200)
    : null;
  return { findings, reason: failed ? (reason ?? "the scan did not run") : null };
}

function where(finding) {
  const data = finding.SourceMetadata?.Data ?? {};
  if (data.Filesystem) return `${data.Filesystem.file.replace(/^\/scan\//, "")}:${data.Filesystem.line ?? 1}`;
  if (data.Git) return `${data.Git.file}:${data.Git.line ?? 1} (commit ${String(data.Git.commit).slice(0, 8)})`;
  return "unknown place";
}

// A copy of the given files under logs/, the only place Docker is sure to mount. `read` gives each file's content.
function exportFiles(files, read) {
  const dir = path.join(root, "logs", "tmp", `secrets-${process.pid}`);
  rmSync(dir, { recursive: true, force: true });
  for (const file of files) {
    const target = path.join(dir, file);
    mkdirSync(path.dirname(target), { recursive: true });
    try {
      read(file, target);
    } catch {
      // deleted in the tree but still in the index
    }
  }
  mkdirSync(dir, { recursive: true });
  return dir;
}

if (mode !== "staged" && mode !== "repo") {
  console.log("usage: secrets.mjs staged|repo");
  process.exit(1);
}

const errors = [];
const findings = [];
const files =
  mode === "staged"
    ? lines(git(["diff", "--cached", "--name-only", "--diff-filter=ACMR"]))
    : lines(git(["ls-files", "--cached", "--others", "--exclude-standard"]));
for (const file of files.filter((f) => ENV_FILE.test(f)))
  errors.push(`${file} is an environment file: it is never committed`);

const scans = [];
if (files.length > 0) {
  const dir = exportFiles(
    files.filter((f) => !ENV_FILE.test(f)),
    mode === "staged"
      ? (file, target) =>
          writeFileSync(target, execFileSync("git", ["show", `:${file}`], { maxBuffer: 64 * 1024 * 1024 }))
      : (file, target) => cpSync(path.join(root, file), target),
  );
  for (const file of files.filter((f) => !ENV_FILE.test(f) && existsSync(path.join(dir, f))))
    errors.push(...inFile(file, readFileSync(path.join(dir, file), "utf8")));
  scans.push(scan(["filesystem", "/scan"], `${dir}:/scan`));
  rmSync(dir, { recursive: true, force: true });
}
if (mode === "repo") {
  scans.push(scan(["git", "file:///repo"], `${root}:/repo`));
  errors.push(...inHistory());
}

for (const s of scans) {
  if (s.reason) errors.push(`the scan did not run, so nothing is known to be clean: ${s.reason}`);
  findings.push(...s.findings);
}
// Same secret seen in the tree and in history: reported once per place.
const places = [...new Set(findings.map((f) => `${where(f)} looks like a secret (${f.DetectorName})`))];
errors.push(...places);

mkdirSync(path.join(root, "logs", "reports"), { recursive: true });
writeFileSync(
  path.join(root, "logs", "reports", "trufflehog.json"),
  `${JSON.stringify({ tool: IMAGE, mode, findings: findings.map((f) => Object.fromEntries(Object.entries(f).filter(([k]) => !WITH_VALUE.includes(k)))) }, null, 2)}\n`,
);

for (const e of errors) console.log(`ERROR secrets: ${e}`);
if (errors.length > 0) process.exit(1);
console.log(`secrets: ${files.length} files${mode === "repo" ? " and the git history" : ""}, no secrets.`);
