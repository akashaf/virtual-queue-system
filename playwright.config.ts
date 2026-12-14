import { defineConfig, devices } from "@playwright/test";
import { readLocalSupabase } from "./tests/local-supabase";

const PORT = Number(process.env.E2E_PORT ?? 3100);
const baseURL = `http://127.0.0.1:${PORT}`;
const supabase = readLocalSupabase();

export default defineConfig({
  testDir: "e2e",
  globalSetup: "./e2e/global-setup.ts",
  globalTeardown: "./e2e/global-teardown.ts",
  fullyParallel: false,
  forbidOnly: !!process.env.CI,
  retries: process.env.CI ? 1 : 0,
  reporter: [["./e2e/load-reporter.ts"], [process.env.CI ? "github" : "list"]],
  use: {
    baseURL,
    trace: "retain-on-failure",
  },
  projects: [
    { name: "chromium", use: { ...devices["Pixel 7"] } },
    // Screenshots, not tests (e2e/*.shots.ts): only `bun run shots` asks for them.
    ...(process.env.SHOTS
      ? [{ name: "shots", testMatch: /\.shots\.ts$/, use: { ...devices["Pixel 7"] } }]
      : []),
  ],
  webServer: {
    command: `bunx next dev --port ${PORT}`,
    url: baseURL,
    reuseExistingServer: !process.env.CI,
    timeout: 120_000,
    // Set here so e2e needs no `.env.local`, and so one pointing elsewhere is overridden:
    // Next.js lets the process's own variables win, so the server always talks to the
    // local stack the specs seed. The secrets are throwaway values.
    env: {
      NEXT_PUBLIC_SUPABASE_URL: supabase.apiUrl,
      NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: supabase.publishableKey,
      SUPABASE_SECRET_KEY: supabase.secretKey,
      OPERATOR_API_KEY: "local-operator-key",
      CRON_SECRET: "local-cron-secret",
      OWNER_SIGN_IN_MAX_DAYS: "7",
      APP_BASE_URL: baseURL,
    },
  },
});
