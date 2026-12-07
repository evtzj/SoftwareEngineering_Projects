import { defineConfig } from "@playwright/test";

const port = 3019;
const baseURL = `http://127.0.0.1:${port}`;

export default defineConfig({
  testDir: "./tests/browser",
  fullyParallel: false,
  workers: 1,
  reporter: "list",
  webServer: {
    command: "node server.mjs",
    url: baseURL,
    env: { PORT: String(port) },
    reuseExistingServer: false,
    timeout: 10000,
  },
  use: {
    baseURL,
    viewport: { width: 1440, height: 1000 },
    channel: "chrome",
  },
});
