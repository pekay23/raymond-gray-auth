import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createPasswordResetMailer } from './password-reset-mail.mjs';

test('reset mail is sent only for a verified credential account', async () => {
  let queries = 0;
  const sent = [];
  const mail = createPasswordResetMailer({
    pool: { query: async (sql, args) => {
      queries++;
      assert.match(sql, /providerId/);
      assert.equal(args[1], 'credential');
      return { rowCount: args[0] === 'password-user' ? 1 : 0 };
    } },
    apiKey: 'synthetic', from: 'sender@example.test',
    fetcher: async (url, options) => { sent.push({ url, options }); return { ok: true }; },
  });
  const url = 'https://auth.example.test/reset?token=synthetic';
  await mail({ user: { id: 'unverified', email: 'unverified@example.test', emailVerified: false }, url });
  assert.equal(queries, 0);
  await mail({ user: { id: 'oauth-only', email: 'oauth@example.test', emailVerified: true }, url });
  assert.equal(sent.length, 0);
  await mail({ user: { id: 'password-user', email: 'password@example.test', emailVerified: true }, url });
  assert.equal(sent.length, 1);
  assert.equal(sent[0].url, 'https://api.resend.com/emails');
  const message = JSON.parse(sent[0].options.body);
  assert.deepEqual(message.to, ['password@example.test']);
  assert.ok(message.text.includes(url));
  assert.ok(sent[0].options.signal instanceof AbortSignal);
});

test('missing configuration disables delivery and failures report no private details', async () => {
  assert.equal(createPasswordResetMailer({ apiKey: '', from: 'sender@example.test' }), undefined);
  for (const fetcher of [async () => ({ ok: false }), async () => { throw Error('synthetic private detail'); }]) {
    let failures = 0;
    const mail = createPasswordResetMailer({
      pool: { query: async () => ({ rowCount: 1 }) }, apiKey: 'synthetic',
      from: 'sender@example.test', fetcher, reportFailure: (...args) => {
        assert.deepEqual(args, []);
        failures++;
      },
    });
    await mail({ user: { id: 'synthetic', email: 'user@example.test', emailVerified: true }, url: 'synthetic' });
    assert.equal(failures, 1);
  }
});
