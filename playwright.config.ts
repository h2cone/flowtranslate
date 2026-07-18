import { defineConfig, devices } from '@playwright/test';
import { loadEnvFiles } from './tests/helpers/load-env';

loadEnvFiles();

const CHROME_PATH =
  process.env.CHROME_PATH ?? 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';

export default defineConfig({
  testDir: './tests/e2e',
  fullyParallel: false,
  workers: 1,
  retries: 0,
  timeout: 120_000,
  expect: { timeout: 15_000 },
  reporter: [['list']],
  use: {
    baseURL: process.env.E2E_FIXTURE_ORIGIN ?? 'http://127.0.0.1:5173',
    trace: 'on-first-retry',
  },
  projects: [
    {
      name: 'fixtures',
      testMatch: /fixtures-pages\.spec\.ts/,
      use: {
        ...devices['Desktop Chrome'],
        channel: 'chrome',
        executablePath: CHROME_PATH,
        headless: true,
      },
    },
    {
      name: 'extension',
      testMatch: /extension-loop\.spec\.ts/,
      // Extension tests create their own launchPersistentContext; they do not use this project's browser
      use: {
        ...devices['Desktop Chrome'],
      },
    },
  ],
  webServer: {
    command: 'node tests/e2e/fixture-server.mjs',
    url: process.env.E2E_FIXTURE_ORIGIN ?? 'http://127.0.0.1:5173/tech-doc.html',
    reuseExistingServer: !process.env.CI,
    timeout: 30_000,
    env: {
      ...process.env,
      PORT: '5173',
    },
  },
});
