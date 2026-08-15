import { expect, test } from "@playwright/test";

test("deployed Pages build reaches a complete live baseline", async ({ page }) => {
  const deadline = Date.now() + 90_000;
  let lastFailure = "deployment did not become reachable";

  while (Date.now() < deadline) {
    try {
      const response = await page.goto("./", {
        waitUntil: "domcontentloaded",
        timeout: 15_000,
      });
      if (!response?.ok()) {
        lastFailure = `deployment returned HTTP ${response?.status() ?? "no response"}`;
      } else {
        await expect(page.getByText("Live source ready", { exact: true })).toBeVisible({
          timeout: Math.min(20_000, deadline - Date.now()),
        });
        return;
      }
    } catch (error) {
      lastFailure = error instanceof Error ? error.message : String(error);
    }

    if (Date.now() < deadline) {
      await page.waitForTimeout(3_000);
    }
  }

  throw new Error(`Pages operational verification failed: ${lastFailure}`);
});
