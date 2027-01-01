#!/usr/bin/env node
// The contract the web copies, built from the declared routes.
//   openapi.mjs generate → writes docs/openapi/api.openapi.json
//   openapi.mjs check    → fails when the file is not what the routes say
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { createApi, PUBLIC_ROUTES } from "../src/api.ts";
import { SESSION } from "../src/platform/http/errors.ts";

const started = Date.now();
const FILE = "docs/openapi/api.openapi.json";
const { version } = JSON.parse(readFileSync("package.json", "utf8"));
const unused = () => Promise.reject(new Error("the contract is built without answering any request"));
const { app } = createApi({
  auth: { issuer: "https://issuer.invalid", audience: "none" },
  database: { use: unused, transaction: unused },
  rooms: { enter: unused, read: unused, save: unused, remove: unused },
  ticketSecrets: [],
  logger: { info: () => undefined, error: () => undefined },
  webOrigins: [],
});
app.openAPIRegistry.registerComponent("securitySchemes", SESSION, {
  type: "http",
  scheme: "bearer",
  bearerFormat: "JWT",
  description: "The access token of Supabase Auth.",
});
const contract = app.getOpenAPI31Document({
  openapi: "3.1.0",
  info: {
    title: "BPMNSmart API",
    version,
    description: 'Every error is `{ "error": "<code>" }`. A path that is not listed here answers 404 `not_found`.',
  },
});
const text = `${JSON.stringify(contract, null, 2)}\n`;
const took = () => `(${((Date.now() - started) / 1000).toFixed(1)}s)`;

// A route added without its schema works and would be missing here: the contract must name every one.
const declared = new Set(
  Object.entries(contract.paths ?? {}).flatMap(([route, methods]) =>
    Object.keys(methods).map((m) => `${m.toUpperCase()} ${route}`),
  ),
);
const undeclared = app.routes
  .filter((r) => r.method !== "ALL")
  .map((r) => `${r.method} ${r.path.replace(/:(\w+)(?:\{[^}]*\})?/g, "{$1}")}`)
  .filter((r) => !declared.has(r));
if (undeclared.length > 0) {
  for (const route of new Set(undeclared)) console.log(`ERROR openapi: ${route} is served and is not in the contract`);
  process.exit(1);
}

// The session is asked for by default. The contract has to say so on every route, and the list of the ones that do not
// ask for it may not keep any that is gone.
const operations = Object.entries(contract.paths ?? {}).flatMap(([route, methods]) =>
  Object.entries(methods).map(([method, operation]) => ({
    name: `${method.toUpperCase()} ${route}`,
    asksForSession: (operation.security ?? []).some((scheme) => SESSION in scheme) && "401" in operation.responses,
  })),
);
const isPublic = new Set(PUBLIC_ROUTES.map((r) => r.replace(/:(\w+)/g, "{$1}")));
const wrong = [
  ...operations
    .filter(({ name, asksForSession }) => !asksForSession && !isPublic.has(name))
    .map(({ name }) => `${name} does not declare its session: add ...privateRoute and ...privateResponses()`),
  ...operations
    .filter(({ name, asksForSession }) => asksForSession && isPublic.has(name))
    .map(({ name }) => `${name} declares a session and is in PUBLIC_ROUTES`),
  ...[...isPublic]
    .filter((name) => !declared.has(name))
    .map((name) => `${name} is in PUBLIC_ROUTES and does not exist`),
];
if (wrong.length > 0) {
  for (const problem of wrong) console.log(`ERROR openapi: ${problem}`);
  process.exit(1);
}

if (process.argv[2] === "check") {
  if (!existsSync(FILE) || readFileSync(FILE, "utf8") !== text) {
    console.log(`ERROR openapi: ${FILE} is not what the routes say; run npm run openapi:generate ${took()}`);
    process.exit(1);
  }
  console.log(`openapi: the contract matches the ${declared.size} routes ${took()}`);
} else {
  mkdirSync(path.dirname(FILE), { recursive: true });
  writeFileSync(FILE, text);
  console.log(`openapi: ${declared.size} routes → ${FILE} ${took()}`);
}
