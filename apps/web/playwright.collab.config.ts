import { defineConfig, devices } from "@playwright/test";

const baseURL = "http://127.0.0.1:3108";
if (
  process.env.DRAWSTUFF_BROWSER_FIXTURE !== "1" ||
  process.env.NEXT_PUBLIC_BASE_URL !== baseURL ||
  process.env.COLLAB_CONTROL_URL !== "https://127.0.0.1:65431"
)
  throw new Error(
    "Run pnpm test:e2e:collab for isolated collaboration fixtures",
  );

export default defineConfig({
  testDir: "./tests/collaboration-e2e",
  outputDir: "test-results/collaboration",
  workers: 1,
  forbidOnly: true,
  timeout: 120_000,
  expect: { timeout: 15_000 },
  use: {
    ...devices["Desktop Chrome"],
    baseURL,
    actionTimeout: 15000,
    viewport: { width: 1728, height: 1080 },
    screenshot: "only-on-failure",
    trace: "retain-on-failure",
    ignoreHTTPSErrors: true, // One-run loopback Worker certificate.
  },
  webServer: {
    command: "pnpm preview --hostname 127.0.0.1 --port 3108",
    url: baseURL,
    timeout: 300_000,
    reuseExistingServer: false,
  },
});
