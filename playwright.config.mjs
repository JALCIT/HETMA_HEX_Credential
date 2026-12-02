import { defineConfig, devices } from '@playwright/test';
// Requires the local stack (npm run stack:start): the real Worker with the built
// site on :8787 and the mock of Mighty.
export default defineConfig({
  testDir: 'tests/e2e',
  timeout: 60000,
  fullyParallel: false,
  workers: 1,
  reporter: [['list']],
  use: {
    baseURL: 'http://127.0.0.1:8787',
    launchOptions: process.env.CHROMIUM_PATH ? { executablePath: process.env.CHROMIUM_PATH } : {},
    trace: 'retain-on-failure',
  },
  projects: [
    { name: 'mobile', use: { ...devices['Pixel 7'], browserName: 'chromium' }, testMatch: /member\.spec\.mjs/ },
    { name: 'desktop', use: { viewport: { width: 1366, height: 900 }, browserName: 'chromium' }, testMatch: /admin\.spec\.mjs/ },
  ],
});
