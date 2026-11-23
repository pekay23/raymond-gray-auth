// Admin interface E2E tests
import { test, expect } from '@playwright/test';

const ADMIN_URL = process.env.ADMIN_URL || 'http://localhost:3000/admin';
const TEST_EMAIL = process.env.TEST_ADMIN_EMAIL || 'demo@example.test';
const TEST_PASSWORD = process.env.TEST_ADMIN_PASSWORD || 'synthetic-demo-password';

/**
 * Authenticate as admin user.
 * This handles the sign-in flow including MFA if needed.
 * For test environments, this can be bypassed via a test session cookie.
 */
async function authenticate(page) {
  // Try to use test session cookie first (for CI environments with pre-configured auth)
  const testSession = process.env.TEST_SESSION_COOKIE;
  if (testSession) {
    await page.context().addCookies([{
      name: 'better-auth.session_token',
      value: testSession,
      domain: 'localhost',
      path: '/',
      httpOnly: true,
      secure: false,
    }]);
    await page.goto(ADMIN_URL);
    await page.waitForSelector('.tabs[role="tablist"]');
    return;
  }

  // Otherwise, go through the full sign-in flow
  await page.goto(ADMIN_URL);
  await page.waitForURL(/.*sign-in.*/);

  // Fill in email
  await page.waitForSelector('#login:not([hidden])', { timeout: 10000 });
  await page.fill('#email', TEST_EMAIL);
  await page.click('button[type="submit"]:has-text("Continue"), button[type="submit"]:has-text("Sign in")');
  
  // Wait for password or MFA step
  await page.waitForSelector('input[type="password"], input[name="password"], input[name="totp"], input[name="code"]', { timeout: 10000 });
  
  // Check if we're at password step
  const passwordInput = page.locator('input[type="password"], input[name="password"]').first();
  if (await passwordInput.isVisible({ timeout: 2000 }).catch(() => false)) {
    await passwordInput.fill(TEST_PASSWORD);
    await page.click('button[type="submit"]:has-text("Continue"), button[type="submit"]:has-text("Sign in")');
    await page.waitForSelector('input[name="totp"], input[name="code"]', { timeout: 10000 });
  }
  
  // Check if we're at MFA/TOTP step
  const totpInput = page.locator('input[name="totp"], input[name="code"]').first();
  if (await totpInput.isVisible({ timeout: 2000 }).catch(() => false)) {
    // For tests, we can't easily generate TOTP.
    // In a real test environment, you'd either:
    // 1. Use a test TOTP secret that generates predictable codes
    // 2. Disable MFA for test accounts
    // 3. Use a test bypass endpoint
    // For now, we'll skip if MFA is required
    console.warn('MFA required but not configured for tests. Tests may fail at this step.');
  }

  // Wait for admin console to load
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
      await expect(page.locator('#realms table tbody tr')).toContainText('Test Realm');
      await expect(page.locator('#realms table tbody tr')).toContainText('test-realm');
    });

    test('should validate slug format', async ({ page }) => {
      await page.waitForSelector('#panel-realms');
      
      // Fill with invalid slug
      await page.fill('#realm-name', 'Invalid Realm');
      await page.fill('#realm-slug', 'Invalid Slug!');
      
      // Submit
      await page.click('#realm-form button[type="submit"]');
      
      // Should show error toast
      await expect(page.locator('.toast-error')).toBeVisible();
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
    test('should create invitation with multiple realms', async ({ page }) => {
      await page.click('#tab-invite');
      await page.waitForSelector('#panel-invite');
      
      // Fill form
      await page.fill('#invite-name', 'Test User');
      await page.fill('#invite-email', 'test@example.com');
      
      // Select realms (if any exist)
      const checkboxes = page.locator('#invite-realms input[type="checkbox"]');
      const count = await checkboxes.count();
      if (count > 0) {
        await checkboxes.first().check();
      }
      
      // Submit
      await page.click('#invite-form button[type="submit"]');
      
      // Should show success toast
      await expect(page.locator('.toast-success, .toast-warning')).toBeVisible();
      
      // Should show invitation result
      await expect(page.locator('#invitation-result')).toContainText('test@example.com');
    });

    test('should support "Add another invite" preserving realm selections', async ({ page }) => {
      await page.click('#tab-invite');
      await page.waitForSelector('#panel-invite');
      
      // Fill form
      await page.fill('#invite-name', 'User One');
      await page.fill('#invite-email', 'user1@example.com');
      
      // Select a realm
      const checkboxes = page.locator('#invite-realms input[type="checkbox"]');
      if (await checkboxes.count() > 0) {
        await checkboxes.first().check();
      }
      
      // Submit first invite
      await page.click('#invite-form button[type="submit"]');
      await expect(page.locator('.toast-success, .toast-warning')).toBeVisible();
      
      // Click "Add another invite"
      await page.click('#invite-add-another');
      
      // Name and email should be cleared
      expect(await page.inputValue('#invite-name')).toBe('');
      expect(await page.inputValue('#invite-email')).toBe('');
      
      // Realm checkbox should still be checked
      if (await checkboxes.count() > 0) {
        expect(await checkboxes.first().isChecked()).toBe(true);
      }
    });
  });

  test.describe('Register OIDC Application', () => {
    test('should register and assign a new client', async ({ page }) => {
      await page.click('#tab-register');
      await page.waitForSelector('#panel-register');
      
      // Fill form
      await page.fill('#new-client-name', 'Test OIDC App');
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

    test('should enable/disable client', async ({ page }) => {
      await page.click('#tab-clients');
      await page.waitForSelector('#panel-clients');
      
      // Find a client row with action button
      const actionBtn = page.locator('#clients .data-table button[data-client-status]').first();
      if (await actionBtn.count() > 0) {
        const initialText = await actionBtn.textContent();
        
        // Click to toggle
        await actionBtn.click();
        
        // Should show toast
        await expect(page.locator('.toast-success')).toBeVisible();
        
        // Button text should change
        await expect(actionBtn).not.toHaveText(initialText);
      }
    });
  });

  test.describe('Accessibility', () => {
    test('should have proper ARIA roles', async ({ page }) => {
      await page.waitForSelector('.tabs[role="tablist"]');
      
      const tablist = page.locator('.tabs[role="tablist"]');
      await expect(tablist).toHaveAttribute('role', 'tablist');
      
      const tabs = page.locator('.tabs button[role="tab"]');
      for (const tab of await tabs.all()) {
        await expect(tab).toHaveAttribute('role', 'tab');
        await expect(tab).toHaveAttribute('aria-selected');
        await expect(tab).toHaveAttribute('aria-controls');
      }
      
      const panels = page.locator('[role="tabpanel"]');
      for (const panel of await panels.all()) {
        await expect(panel).toHaveAttribute('role', 'tabpanel');
        await expect(panel).toHaveAttribute('aria-labelledby');
      }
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

  test.describe('Responsive Design', () => {
    test('should adapt to mobile viewport', async ({ page }) => {
      await page.setViewportSize({ width: 375, height: 667 });
      await page.waitForSelector('.tabs[role="tablist"]');
      
      // Tabs should be scrollable
      const tabs = page.locator('.tabs');
      await expect(tabs).toHaveCSS('overflow-x', 'auto');
      
      // Form actions should stack
      const formActions = page.locator('.form-actions');
      await expect(formActions).toHaveCSS('flex-direction', 'column');
    });

    test('tables should scroll horizontally on mobile', async ({ page }) => {
      await page.setViewportSize({ width: 375, height: 667 });
      await page.click('#tab-clients');
      await page.waitForSelector('#panel-clients');
      
      const tableContainer = page.locator('#clients .table-container');
      await expect(tableContainer).toHaveCSS('overflow-x', 'auto');
    });
  });
});