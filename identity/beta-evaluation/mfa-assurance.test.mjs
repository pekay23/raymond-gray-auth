import { test } from 'node:test';
import { strict as assert } from 'node:assert';
import { hasFreshMfa } from './mfa-assurance.mjs';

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
