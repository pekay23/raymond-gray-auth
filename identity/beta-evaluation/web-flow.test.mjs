import { test } from 'node:test';
import { strict as assert } from 'node:assert';
import { chromium } from 'playwright';
import { base32 } from '@better-auth/utils/base32';
import { createOTP } from '@better-auth/utils/otp';

test('synthetic browser sign-in, authenticator enrollment and account view', { timeout: 60000 }, async () => {
  const browser = await chromium.launch({ headless: true });
  try {
    const page = await browser.newPage();
    await page.goto('http://localhost:4300/sign-in');
    console.error('Synthetic browser: sign-in page loaded');
    await page.getByLabel('Email address').fill('demo@example.test');
    await page.locator('#password').fill('synthetic-demo-password');
    await page.getByRole('button', { name: 'Sign in', exact: true }).click();
    await page.getByRole('button', { name: 'Start setup' }).waitFor({ timeout: 15000 });
    console.error('Synthetic browser: sign-in completed');
    await page.goto('http://localhost:4300/account');
    await page.getByRole('heading', { name: 'Your account' }).waitFor({ timeout: 10000 });
    await page.getByRole('link', { name: 'Verify your identity to manage linked accounts' }).waitFor({ timeout: 10000 });
    assert.equal(await page.locator('#link-google').isVisible(), false);
    await page.goto('http://localhost:4300/mfa');
    await page.getByRole('button', { name: 'Start setup' }).waitFor({ timeout: 10000 });
    await page.locator('#enroll-password').fill('synthetic-demo-password');
    await page.getByRole('button', { name: 'Start setup' }).click();
    await page.locator('#setup-key').waitFor({ state: 'visible', timeout: 15000 });
    console.error('Synthetic browser: enrollment started');
    const key = await page.locator('#setup-key').textContent();
    const secret = new TextDecoder().decode(base32.decode(key));
    const code = await createOTP(secret).totp();
    await page.getByLabel('Authenticator code', { exact: true }).last().fill(code);
    await page.getByRole('button', { name: 'Finish setup' }).click();
    await page.locator('#backup-codes').waitFor({ state: 'visible', timeout: 15000 });
    assert.ok(await page.locator('#backup-code-list li').count() >= 5);
    const recoveryCode = await page.locator('#backup-code-list li').first().textContent();
    assert.equal(await page.locator('#finish-enrollment').isEnabled(), false);
    await page.locator('#backup-codes-saved').check();
    await page.getByRole('button', { name: 'Continue' }).click();
    await page.getByRole('heading', { name: 'Your account' }).waitFor({ timeout: 20000 });
    assert.equal(await page.locator('#verify-mfa').isVisible(), false);
    assert.equal(await page.locator('#setup-key').textContent(), '');
    await page.getByText('Password sign-in').waitFor({ timeout: 10000 });
    await page.getByText('Google linking is unavailable until the OAuth client is configured.').waitFor({ timeout: 10000 });
    assert.equal(await page.locator('#link-google').isVisible(), false);
    await page.getByRole('button', { name: 'Sign out' }).click();
    await page.getByLabel('Email address').waitFor({ timeout: 10000 });
    await page.getByLabel('Email address').fill('demo@example.test');
    await page.locator('#password').fill('synthetic-demo-password');
    await page.getByRole('button', { name: 'Sign in', exact: true }).click();
    await page.getByRole('button', { name: 'Use a recovery code' }).waitFor({ timeout: 15000 });
    await page.getByRole('button', { name: 'Use a recovery code' }).click();
    await page.getByLabel('One-time recovery code').fill(recoveryCode.trim());
    await page.getByRole('button', { name: 'Verify recovery code' }).click();
    await page.getByRole('heading', { name: 'Your account' }).waitFor({ timeout: 20000 });
  } finally { await browser.close(); }
});

test('Google-only account can start authenticator enrollment without a password', { timeout: 30000 }, async () => {
  const browser = await chromium.launch({ headless: true });
  try {
    const page = await browser.newPage();
    let enrollmentBody;
    await page.route('**/api/auth/get-session', route => route.fulfill({ json: {
      user: { id: 'synthetic-google-owner', email: 'owner@example.test', twoFactorEnabled: false },
      session: { id: 'synthetic-session', createdAt: new Date().toISOString(), twoFactorVerified: false },
    } }));
    await page.route('**/api/auth/list-accounts', route => route.fulfill({ json: [{ id: 'google-account', providerId: 'google' }] }));
    await page.route('**/api/auth/two-factor/enable', async route => {
      enrollmentBody = route.request().postDataJSON();
      await route.fulfill({ json: { totpURI: 'otpauth://totp/Raymond%20Gray?secret=JBSWY3DPEHPK3PXP', backupCodes: ['a','b','c','d','e','f'] } });
    });
    await page.goto('http://localhost:4300/mfa');
    await page.getByRole('button', { name: 'Start setup' }).waitFor({ timeout: 10000 });
    assert.equal(await page.locator('#enroll-password-wrap').isHidden(), true);
    assert.match(await page.locator('#enroll-intro').textContent(), /signed in with Google/i);
    await page.getByRole('button', { name: 'Start setup' }).click();
    await page.locator('#setup-key').waitFor({ state: 'visible', timeout: 10000 });
    assert.deepEqual(enrollmentBody, {});
  } finally { await browser.close(); }
});
