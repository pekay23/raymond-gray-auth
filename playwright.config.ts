import { defineConfig, devices } from '@playwright/test';

export default defineConfig({
  testDir: './identity/beta-evaluation/tests',
  fullyParallel: true,
  forbidOnly: !!process.env.CI,
  retries: process.env.CI ? 2 : 0,
  workers: process.env.CI ? 1 : undefined,
  reporter: 'html',
  use: {
    baseURL: process.env.ADMIN_URL || 'http://localhost:4300',
    trace: 'on-first-retry',
    screenshot: 'only-on-failure',
    video: 'retain-on-failure',
  },
  projects: [
    {
      name: 'chromium',
      use: { ...devices['Desktop Chrome'] },
    },
    {
      name: 'firefox',
      use: { ...devices['Desktop Firefox'] },
    },
    {
      name: 'webkit',
      use: { ...devices['Desktop Safari'] },
    },
    {
      name: 'Mobile Chrome',
      use: { ...devices['Pixel 5'] },
    },
    {
      name: 'Mobile Safari',
      use: { ...devices['iPhone 12'] },
    },
  ],
  webServer: process.env.CI ? {
    command: 'bun identity/beta-evaluation/local-server.mjs',
    url: 'http://localhost:4300/admin',
    reuseExistingServer: false,
    timeout: 120000,
  } : {
    command: 'bun identity/beta-evaluation/local-server.mjs',
    url: 'http://localhost:4300/admin',
    reuseExistingServer: true,
    timeout: 120000,
  },
  expect: {
    toHaveScreenshot: { maxDiffPixels: 100 },
  },
});