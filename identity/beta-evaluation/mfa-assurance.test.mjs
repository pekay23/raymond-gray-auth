import { test } from 'node:test';
import { strict as assert } from 'node:assert';
import { hasFreshMfa, requestsEssentialMfa } from './mfa-assurance.mjs';

test('linking and authorization require an enabled factor and fresh server proof', () => {
  const now = Date.now();
  const session = { twoFactorVerified: true, twoFactorVerifiedAt: new Date(now) };
  assert.equal(hasFreshMfa(session, { twoFactorEnabled: true }, now), true);
  assert.equal(hasFreshMfa(session, { twoFactorEnabled: false }, now), false);
  assert.equal(hasFreshMfa({ ...session, twoFactorVerified: false }, { twoFactorEnabled: true }, now), false);
  assert.equal(hasFreshMfa({ ...session, twoFactorVerifiedAt: new Date(now - 15 * 60 * 1000) }, { twoFactorEnabled: true }, now), false);
  assert.equal(hasFreshMfa({ ...session, twoFactorVerifiedAt: new Date(now + 30001) }, { twoFactorEnabled: true }, now), false);
  assert.equal(hasFreshMfa({ ...session, twoFactorVerifiedAt: 'invalid' }, { twoFactorEnabled: true }, now), false);
});

test('only an essential supported ACR triggers MFA interaction', () => {
  const level = 'urn:raymond-gray:auth:mfa';
  const request = acr => new URLSearchParams({ claims: JSON.stringify({ id_token: { acr } }) });
  assert.equal(requestsEssentialMfa(new URLSearchParams({ acr_values: level, prompt: 'login', max_age: '300' })), false);
  assert.equal(requestsEssentialMfa(request({ essential: true, values: [level] })), true);
  assert.equal(requestsEssentialMfa(request({ essential: true, value: level })), true);
  assert.equal(requestsEssentialMfa(request({ essential: false, values: [level] })), false);
  assert.equal(requestsEssentialMfa(request({ essential: true, values: ['other'] })), false);
  assert.equal(requestsEssentialMfa(new URLSearchParams({ claims: '{' })), false);
});
