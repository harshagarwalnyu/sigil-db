import { fileURLToPath } from "node:url";
import { defineConfig } from "@playwright/test";
import { baseURL, testEnv } from "./environment";

export default defineConfig({
  testDir: "./tests",
  outputDir: "./test-results",
  globalSetup: "./global-setup.ts",
  workers: 1,
  fullyParallel: false,
  retries: process.env.CI ? 1 : 0,
  reporter: [["list"], ["html", { outputFolder: "./playwright-report", open: "never" }]],
  use: { baseURL, browserName: "chromium", trace: "on-first-retry" },
  webServer: {
    command: "npm run build && node server/dist/index.js",
    cwd: fileURLToPath(new URL("../", import.meta.url)),
    url: `${baseURL}/api/health`,
    timeout: 120_000,
    reuseExistingServer: false,
    env: testEnv,
  },
});
