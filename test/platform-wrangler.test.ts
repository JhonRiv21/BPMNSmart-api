import { spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { root, run } from "./temp-repo.ts";

// The real wrangler, talking to a Cloudflare made up here: what the platform probe reads is what this version prints.
const ACCOUNT = "e".repeat(32);
const configuration = (id: string, name: string) => ({
  id: id.repeat(32),
  name,
  origin: { host: "a-rather-long-name.example.invalid", port: 5432, scheme: "postgresql", user: "u", database: "d" },
  caching: { disabled: true },
  mtls: {},
  origin_connection_limit: 10,
});

describe("what wrangler prints", () => {
  let server: Server;
  let dir: string;
  let existing: object[] = [];
  beforeAll(async () => {
    mkdirSync(path.join(root, "logs/tmp"), { recursive: true });
    dir = mkdtempSync(path.join(root, "logs/tmp/wrangler-"));
    writeFileSync(path.join(dir, "wrangler.json"), '{"name":"bpmnsmart-api-probe","compatibility_date":"2026-01-01"}');
    server = createServer((request, response) => {
      const isList = request.url?.includes("/hyperdrive/configs");
      const error = { code: 10007, message: "This Worker does not exist on your account." };
      response.writeHead(isList ? 200 : 404, { "content-type": "application/json" });
      response.end(
        JSON.stringify({
          success: isList,
          errors: isList ? [] : [error],
          messages: [],
          result: isList ? existing : null,
        }),
      );
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  });
  afterAll(() => {
    server.close();
    rmSync(dir, { recursive: true, force: true });
  });

  const wrangler = (...args: string[]) =>
    new Promise<{ code: number | null; text: string }>((resolve) => {
      const child = spawn(path.join(root, "node_modules/.bin/wrangler"), [...args, "-c", "wrangler.json"], {
        cwd: dir,
        env: {
          ...process.env,
          CLOUDFLARE_API_BASE_URL: `http://127.0.0.1:${(server.address() as AddressInfo).port}/client/v4`,
          CLOUDFLARE_API_TOKEN: "made-up",
          CLOUDFLARE_ACCOUNT_ID: ACCOUNT,
          CI: "1",
          NO_COLOR: "1",
          WRANGLER_HIDE_BANNER: "true",
          WRANGLER_SEND_METRICS: "false",
          WRANGLER_WRITE_LOGS: "false",
        },
      });
      let text = "";
      for (const stream of [child.stdout, child.stderr]) stream.on("data", (chunk) => (text += String(chunk)));
      child.on("close", (code) => resolve({ code, text }));
    });
  const read = (text: string) => {
    const code = `import { configurationsIn } from "./scripts/lib/probe-deployment.mjs";
      console.log(JSON.stringify(configurationsIn(process.env.TEXT)));`;
    return JSON.parse(run(root, "node", ["--input-type=module", "-e", code], { env: { TEXT: text } }).out) as unknown;
  };

  it("the list of Hyperdrive is read whole, and an empty one is told from one that cannot be read", async () => {
    expect(read((await wrangler("hyperdrive", "list")).text)).toEqual([]);
    existing = [configuration("a", "bpmnsmart-api-probe-transaction"), configuration("b", "another")];
    const { text } = await wrangler("hyperdrive", "list");
    expect(read(text)).toEqual([
      { id: "a".repeat(32), name: "bpmnsmart-api-probe-transaction" },
      { id: "b".repeat(32), name: "another" },
    ]);
    for (const other of [
      "",
      JSON.stringify(existing),
      text.replace("probe-transaction", "pro…"),
      text.replace("│ id ", "│ x "),
    ])
      expect(read(other)).toBeNull();
  });

  it("a Worker that is gone is told by its code", async () => {
    const { code, text } = await wrangler("deployments", "list", "--name", "bpmnsmart-api-probe", "--json");
    expect(code).toBe(1);
    expect(text).toContain("[code: 10007]");
  });
});
