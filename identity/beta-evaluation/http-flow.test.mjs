import { test } from 'node:test';
import { strict as assert } from 'node:assert';

test('local interface serves assets and synthetic sign-in', { timeout: 30000 }, async () => {
  const page = await fetch('http://localhost:4300/sign-in');
  assert.equal(page.status, 200);
  assert.match(await page.text(), /Sign in/);
  assert.equal((await fetch('http://localhost:4300/account')).status, 200);
  for (const asset of ['sign-in.css', 'sign-in.js', 'passkey-client.mjs', 'logo.webp', 'workshop.webp']) {
    assert.equal((await fetch(`http://localhost:4300/assets/${asset}`)).status, 200);
  }
  const login = await fetch('http://localhost:4300/api/auth/sign-in/email', {
    method: 'POST', headers: { 'content-type': 'application/json', origin: 'http://localhost:4300' },
    body: JSON.stringify({ email: 'demo@example.test', password: 'synthetic-demo-password' }),
  });
  assert.equal(login.status, 200);
  assert.ok(login.headers.getSetCookie().some(cookie => cookie.includes('session_token')));
});
