import { defineConfig } from "vitest/config";

// API tests run against a real MySQL loaded with `npm run db:setup` (see the
// api-tests job in .github/workflows/app.yml). They share one database, so files run in order.
export default defineConfig({
  test: {
    include: ["server/test/**/*.test.ts"],
    testTimeout: 30_000,
    hookTimeout: 60_000,
    fileParallelism: false,
  },
});
