import { defineConfig, devices } from "@playwright/test";

const pagesUrl = process.env.PAGES_URL;

if (!pagesUrl) {
  throw new Error("PAGES_URL is required for operational verification");
}

export default defineConfig({
  testDir: "./tests/operational",
  testMatch: "pages-live.spec.ts",
  fullyParallel: false,
  workers: 1,
  retries: 0,
  timeout: 100_000,
  expect: { timeout: 15_000 },
  use: {
    ...devices["Desktop Chrome"],
    baseURL: pagesUrl,
    viewport: { width: 844, height: 390 },
    screenshot: "off",
    trace: "off",
    video: "off",
  },
});
