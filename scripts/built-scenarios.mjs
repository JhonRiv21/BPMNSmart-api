#!/usr/bin/env node
// Every scenario this repo says it built (progress/built.json) has a test that ran and passed, named after its key:
// "[H00-04] …". It reads the results of the runs, never the source, so a test that is skipped, commented out or
// failing does not count.
//   built-scenarios.mjs <results.json> [<results.json> …]     Vitest's JSON reports, all of the same gate
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";

const errors = [];
const readJson = (file) => {
  if (existsSync(file)) return JSON.parse(readFileSync(file, "utf8"));
  errors.push(`${file} does not exist`);
  return null;
};

const reports = process.argv.slice(2);
if (reports.length === 0) errors.push("no test results were given");
const scenarios = readJson("progress/scenarios.json")?.scenarios ?? [];
const built = readJson("progress/built.json")?.built ?? [];
const mine = new Set(scenarios.filter((s) => s.repos.includes("api")).map((s) => s.id));

const tests = reports
  .flatMap((file) => readJson(file)?.testResults ?? [])
  .flatMap((file) => {
    // A test declared as one that fails is reported as passed when it fails, and the report does not say so.
    const expectsFailure = existsSync(file.name) && /\.fails\b|\bfails\s*:/.test(readFileSync(file.name, "utf8"));
    return file.assertionResults.map((test) => ({
      key: /^\[(H\d{2}-\d{2})\]/.exec(test.title)?.[1],
      file: path.relative(process.cwd(), file.name),
      passed: test.status === "passed" && !expectsFailure,
    }));
  })
  .filter((test) => test.key);

for (const id of built) {
  const own = tests.filter((test) => test.key === id);
  if (!mine.has(id)) errors.push(`${id} is marked as built and is not a scenario of this repo`);
  else if (own.length === 0) errors.push(`${id} is marked as built and no test named [${id}] ran`);
  else if (!own.every((test) => test.passed))
    errors.push(`${id} is marked as built and a test named after it did not pass`);
}
for (const { key, file } of tests)
  if (!mine.has(key)) errors.push(`${file} has a test named after ${key}, which is not a scenario of this repo`);

for (const error of new Set(errors)) console.log(`ERROR built scenarios: ${error}`);
if (errors.length > 0) process.exit(1);
console.log(`built scenarios: ${built.length} of ${mine.size}, each with a test that ran and passed.`);
