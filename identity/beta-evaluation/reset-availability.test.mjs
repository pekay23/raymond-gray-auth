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

test('double-submit token works across handler instances and rejects foreign origins', async () => {
  const origin = 'https://auth.example.test';
  const options = { auth: { handler: async () => new Response('ok') }, pool: {}, origin };
  const first = createManagedHandler(options);
  const second = createManagedHandler(options);
  const capabilities = await first(new Request(`${origin}/api/auth/managed/capabilities`));
  const { csrfToken } = await capabilities.json();
  const cookie = capabilities.headers.getSetCookie()[0].split(';')[0];
  const post = requestOrigin => second(new Request(`${origin}/local-test`, {
    method: 'POST', headers: { origin: requestOrigin, cookie, 'x-csrf-token': csrfToken },
  }));
  assert.equal((await post(origin)).status, 200);
  assert.equal((await post('https://other.example.test')).status, 403);
});
