import { defineConfig } from "@playwright/test";
import base from "./playwright.config.js";

const origin = "http://127.0.0.1:4173";
export default defineConfig({
  ...base,
  use: {
    ...base.use,
    baseURL: origin,
    serviceWorkers: "block",
    ...(process.env.CUTOVER_CHROME ? { launchOptions: { executablePath: process.env.CUTOVER_CHROME } } : {}),
  },
  webServer: {
    command: "npx vite preview --base /ai/staging/ --outDir dist-staging --host 127.0.0.1 --port 4173 --strictPort",
    url: `${origin}/ai/staging/`,
    timeout: 30_000,
    reuseExistingServer: false,
  },
});
