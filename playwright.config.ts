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
  webServer: process.env.CI ? undefined : {
    command: 'bun identity/beta-evaluation/local-server-production.mjs',
    url: 'http://localhost:4300/admin',
    reuseExistingServer: true,
    timeout: 180000,
    env: {
      AUTH_SECRET: 'XYkpD7XD2rFXVnxxX022Tv8NKt5QrXDSlJy2eIjkftssCxwI8lxewjqQdUhqj4dr',
      AUTH_DIGEST_KEY: 'PDQxy1yuxf3FI3eVyB15Ikd3FJUnJ4L8ZBiaR/HwxdXpV+2LgWir9rzpwZynFKgJ',
      AUTH_DATABASE_URL: 'postgresql://neondb_owner:npg_1IJ2DMWbNkST@ep-dry-feather-bdqi9rwi-pooler.c-8.us-east-2.aws.neon.tech/raymond_gray_auth_managed?sslmode=require&channel_binding=require',
      AUTH_GOOGLE_CLIENT_ID: '11518860653-tmealj7i71afkncu1ra9vek8kr4pt65c.apps.googleusercontent.com',
      AUTH_GOOGLE_CLIENT_SECRET: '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',
      AUTH_OAUTH_CLIENT_ADMIN_EMAIL: 'floowdis@gmail.com',
      REQUIRE_TOTP: 'false',
      ENABLE_PASSKEYS: 'true',
      IDENTITY_LOCAL_ORIGIN: 'http://localhost:4300',
    },
  },
  expect: {
    toHaveScreenshot: { maxDiffPixels: 100 },
  },
});