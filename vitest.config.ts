import { cloudflareTest } from "@cloudflare/vitest-plugin";
import { defineConfig } from "vitest/config";

// The code of the Worker runs inside workerd; the harness (guards, gate, rules), in Node. Neither needs a container.
// The git hooks are apart because their search for secrets does. What needs Postgres is in vitest.integration.config.ts.
export default defineConfig({
  test: {
    projects: [
      {
        plugins: [
          cloudflareTest({
            wrangler: { configPath: "./wrangler.jsonc" },
            miniflare: {
              // Nobody listens there: these tests never reach a database.
              bindings: {
                AUTH_AUDIENCE: "authenticated",
                AUTH_ISSUER: "http://127.0.0.1:1/auth/v1",
                DATABASE_URL: "postgres://nobody@127.0.0.1:1/none",
                PREPARED_STATEMENTS: "true",
                ROOM_TICKET_SECRET: "only-for-the-tests-and-long-enough",
                WEB_ORIGINS: "http://127.0.0.1:4910,http://127.0.0.1:4911",
              },
            },
          }),
        ],
        // The first test of a file loads the whole Worker, which takes seconds on a busy machine.
        test: { name: "worker", include: ["src/**/test/*.test.ts"], testTimeout: 30_000 },
      },
      {
        test: { name: "harness", include: ["test/*.test.ts"], testTimeout: 60_000, hookTimeout: 60_000 },
      },
      {
        test: {
          name: "git-hooks", // Each search starts a container: with several gates at once on the machine it takes its time.
          include: ["test/git-hooks/*.test.ts"],
          testTimeout: 180_000,
          hookTimeout: 180_000,
        },
      },
    ],
  },
});
