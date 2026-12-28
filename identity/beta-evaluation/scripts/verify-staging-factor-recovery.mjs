// Run only in the protected Auth staging workflow with the approved synthetic fixture.
import assert from 'node:assert/strict';
import { base32 } from '@better-auth/utils/base32';
import { createOTP } from '@better-auth/utils/otp';

const origin = 'https://raymond-gray-auth-staging.mazisiparkes.workers.dev';
const gate = process.env.STAGING_GATE;
assert.ok(gate && process.env.GITHUB_ACTIONS === 'true', 'Protected staging workflow required.');
const password = 'synthetic-rg006-only-password';
const ids = { owner: 'rg006-stage-owner', reviewer: 'rg006-stage-reviewer', target: 'rg006-stage-target' };
const email = name => `rg006-${name}@example.test`;

function client() {
  const jar = new Map();
  return async (path, body, expected = 200) => {
    const response = await fetch(`${origin}/api/auth/${path}`, {
      method: 'POST', redirect: 'error',
      headers: { origin, 'content-type': 'application/json', 'x-rg-staging-token': gate,
        cookie: [...jar].map(([key, value]) => `${key}=${value}`).join('; ') },
      body: JSON.stringify(body),
    });
    for (const cookie of response.headers.getSetCookie()) {
      const pair = cookie.split(';', 1)[0], index = pair.indexOf('=');
      if (index < 1) continue;
      const key = pair.slice(0, index), value = pair.slice(index + 1);
      if (!value || /max-age=0(?:;|$)/i.test(cookie)) jar.delete(key);
      else jar.set(key, value);
    }
    assert.equal(response.status, expected, `${path} returned HTTP ${response.status}`);
    return response.json().catch(() => ({}));
  };
}

async function enroll(request, name) {
  await request('sign-in/email', { email: email(name), password });
  const { totpURI } = await request('two-factor/enable', { password });
  assert.ok(totpURI, 'Synthetic enrollment did not return a TOTP URI.');
  const secret = new TextDecoder().decode(base32.decode(new URL(totpURI).searchParams.get('secret')));
  const otp = () => createOTP(secret).totp();
  await request('two-factor/verify-totp', { code: await otp() });
  await request('sign-out', {});
  const challenge = await request('sign-in/email', { email: email(name), password });
  assert.equal(challenge.twoFactorRedirect, true);
  await request('two-factor/verify-totp', { code: await otp() });
}

const owner = client(), reviewer = client(), target = client();
await enroll(owner, 'owner');
await enroll(reviewer, 'reviewer');
await enroll(target, 'target');
const { id } = await owner('managed/admin/recovery/request', { userId: ids.target, caseReference: 'CASE-RG006', identityVerified: true });
assert.ok(id, 'Recovery request was not created.');
await owner('managed/admin/recovery/approve', { id, identityVerified: true }, 403);
await reviewer('managed/admin/recovery/approve', { id, identityVerified: true });
await target('sign-in/email', { email: email('target'), password }, 403);
await owner('managed/admin/user-status', { userId: ids.target, suspended: false, reason: 'reinstatement' });
await enroll(target, 'target');
await owner('sign-out', {});
await reviewer('sign-out', {});
await target('sign-out', {});
console.log('Protected synthetic recovery, independent approval, suspension and reenrollment passed.');
