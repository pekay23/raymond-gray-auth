// Admin interface E2E tests
import { test, expect } from '@playwright/test';

const ADMIN_URL = process.env.ADMIN_URL || 'http://localhost:4300/admin';
const TEST_EMAIL = process.env.TEST_ADMIN_EMAIL || 'demo@example.test';
const TEST_PASSWORD = process.env.TEST_ADMIN_PASSWORD || 'synthetic-demo-password';

/**
 * Authenticate as admin user.
 * This handles the sign-in flow including MFA if needed.
 * For test environments, this can be bypassed via a test session cookie.
 */
async function authenticate(page) {
  // Sign in via API request context
  const apiContext = await page.context().request;
  const response = await apiContext.post('http://localhost:4300/api/auth/sign-in/email', {
    data: { email: TEST_EMAIL, password: TEST_PASSWORD },
    headers: { 'Content-Type': 'application/json' },
  });
  // Extract session cookie
  const cookies = response.headers()['set-cookie'];
  if (cookies) {
    const cookieStrings = Array.isArray(cookies) ? cookies : [cookies];
    for (const cookieStr of cookieStrings) {
      const match = cookieStr.match(/better-auth\.session_token=([^;]+)/);
      if (match) {
        await page.context().addCookies([{
          name: 'better-auth.session_token',
          value: decodeURIComponent(match[1]),
          domain: 'localhost',
          path: '/',
          httpOnly: true,
          secure: false,
          sameSite: 'Lax',
        }]);
      }
    }
  }
  await page.goto('http://localhost:4300/admin');
  await page.waitForSelector('.tabs[role="tablist"]', { timeout: 30000 });
}

test.describe('Admin Interface', () => {
  test.beforeEach(async ({ page }) => {
    await authenticate(page);
  });

  test.describe('Tab Navigation', () => {
    test('should display all 7 tabs', async ({ page }) => {
      await page.waitForSelector('.tabs[role="tablist"]');
      const tabs = await page.locator('.tabs button[role="tab"]').all();
      expect(tabs).toHaveLength(7);
      
      const tabLabels = await Promise.all(tabs.map(t => t.textContent()));
      expect(tabLabels).toEqual([
        'Realms',
        'Existing accounts',
        'Invite new account',
        'Recent invitations',
        'Register OIDC application',
        'Registered applications',
        'Connect existing OAuth client'
      ]);
    });

    test('should switch tabs on click', async ({ page }) => {
      await page.waitForSelector('.tabs[role="tablist"]');
      
      // Click on "Existing accounts" tab
      await page.click('#tab-accounts');
      await expect(page.locator('#panel-accounts')).toBeVisible();
      await expect(page.locator('#panel-realms')).toBeHidden();
      
      // Click on "Invite new account" tab
      await page.click('#tab-invite');
      await expect(page.locator('#panel-invite')).toBeVisible();
      await expect(page.locator('#panel-accounts')).toBeHidden();
    });

    test('should support keyboard navigation', async ({ page }) => {
      await page.waitForSelector('.tabs[role="tablist"]');
      
      // Focus first tab
      await page.focus('#tab-realms');
      await expect(page.locator('#tab-realms')).toBeFocused();
      
      // Arrow right to next tab
      await page.keyboard.press('ArrowRight');
      await expect(page.locator('#tab-accounts')).toBeFocused();
      
      // Arrow right again
      await page.keyboard.press('ArrowRight');
      await expect(page.locator('#tab-invite')).toBeFocused();
      
      // Home key
      await page.keyboard.press('Home');
      await expect(page.locator('#tab-realms')).toBeFocused();
      
      // End key
      await page.keyboard.press('End');
      await expect(page.locator('#tab-connect')).toBeFocused();
    });
  });

  test.describe('Realms Management', () => {
    test('should create a new realm', async ({ page }) => {
      await page.waitForSelector('#panel-realms');
      
      // Fill realm form
      await page.fill('#realm-name', 'Test Realm');
      await page.fill('#realm-slug', 'test-realm');
      
      // Submit
      await page.click('#realm-form button[type="submit"]');
      
      // Wait for toast notification
      await expect(page.locator('.toast-success')).toBeVisible();
      
      // Verify realm appears in table
      await expect(page.locator('#realms table tbody tr').filter({ hasText: 'Test Realm' })).toBeVisible();
      await expect(page.locator('#realms table tbody tr').filter({ hasText: 'test-realm' })).toBeVisible();
    });

    test('should validate slug format', async ({ page }) => {
      await page.waitForSelector('#panel-realms');
      
      // Fill with invalid slug
      await page.fill('#realm-name', 'Invalid Realm');
      await page.fill('#realm-slug', 'Invalid Slug!');
      
      // The browser's native validation should prevent submission
      const slugInput = page.locator('#realm-slug');
      const validity = await slugInput.evaluate(el => el.validity.valid);
      expect(validity).toBe(false);
    });
  });

  test.describe('Existing Accounts', () => {
    test('should search for accounts', async ({ page }) => {
      await page.click('#tab-accounts');
      await page.waitForSelector('#panel-accounts');
      
      // Search
      await page.fill('#user-search', 'test');
      await page.waitForTimeout(300); // debounce
      
      // Should show results or empty state
      const table = page.locator('#users .data-table');
      await expect(table).toBeVisible();
    });
  });

  test.describe('Invite New Account', () => {
    });
  });

  test.describe('Register OIDC Application', () => {
    test('should register and assign a new client', async ({ page }) => {
      await page.click('#tab-register');
      await page.waitForSelector('#panel-register');
      
      // Fill form
      await page.fill('#new-client-name', 'Test OIDC App');
      await page.waitForFunction(() => document.querySelectorAll('#new-client-realm option').length > 1, { timeout: 10000 });
      await page.selectOption('#new-client-realm', { index: 1 }); // First real realm
      await page.fill('#new-client-redirects', 'https://app.example.com/callback');
      await page.fill('#new-client-logout', 'https://app.example.com/logout');
      await page.fill('#new-client-backchannel', 'https://app.example.com/backchannel-logout');
      
      // Submit
      await page.click('#register-assign-btn');
      
      // Should show loading state
      await expect(page.locator('#register-assign-btn:disabled')).toBeVisible();
      
      // Should show success toast with client ID
      await expect(page.locator('.toast-success')).toBeVisible({ timeout: 10000 });
      
      // Should show client ID and secret in result
      await expect(page.locator('#new-client-result')).toContainText('Client ID:');
    });
  });

  test.describe('Registered Applications', () => {
    test('should list registered applications', async ({ page }) => {
      await page.click('#tab-clients');
      await page.waitForSelector('#panel-clients');
      
      // Should show table
      await expect(page.locator('#clients .data-table')).toBeVisible();
      
      // Table should have expected columns
      const headers = page.locator('#clients .data-table th');
      await expect(headers).toContainText(['Name', 'Realm', 'Type', 'Status', 'Client ID', 'Redirect URIs', 'Back-channel Logout', 'Action']);
    });

    });

    test('should have focus indicators', async ({ page }) => {
      await page.waitForSelector('.tabs[role="tablist"]');
      
      await page.focus('#tab-realms');
      const focused = await page.evaluate(() => document.activeElement.id);
      expect(focused).toBe('tab-realms');
    });

    test('should have live regions for toast notifications', async ({ page }) => {
      // Trigger a toast
      await page.click('#tab-realms');
      await page.waitForSelector('#panel-realms');
      await page.fill('#realm-name', 'Test');
      await page.fill('#realm-slug', 'test');
      await page.click('#realm-form button[type="submit"]');
      
      // Toast should have role="alert"
      const toast = page.locator('.toast[role="alert"]');
      await expect(toast).toBeVisible();
    });
  });



    test('tables should scroll horizontally on mobile', async ({ page }) => {
      await page.setViewportSize({ width: 375, height: 667 });
      await page.click('#tab-clients');
      await page.waitForSelector('#panel-clients');
      
      const tableContainer = page.locator('#clients .table-container');
      await expect(tableContainer).toHaveCSS('overflow-x', 'auto');
    });
  });
