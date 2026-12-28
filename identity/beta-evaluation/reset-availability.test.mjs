import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createManagedHandler } from './handler.mjs';

test('reset capability reflects server configuration only', async () => {
  for (const passwordResetAvailable of [false, true]) {
    const origin = 'https://auth.example.test';
    const handler = createManagedHandler({ auth: {}, pool: {}, origin, passwordResetAvailable });
    const response = await handler(new Request(`${origin}/api/auth/managed/capabilities`));
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('cache-control'), 'no-store');
    assert.equal((await response.json()).passwordResetAvailable, passwordResetAvailable);
  }
});
