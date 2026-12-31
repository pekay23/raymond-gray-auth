import { test } from 'node:test';
import assert from 'node:assert/strict';
import { generateKeyPair, exportJWK, createLocalJWKSet, SignJWT } from 'jose';
import { employeeServiceVerifier, employeeVerifiedSession } from '../src/employee-trust.mjs';

test('service tokens require exact issuer audience caller scope and short lifetime', async () => {
  const { privateKey, publicKey } = await generateKeyPair('RS256');
  const key = { ...await exportJWK(publicKey), kid: 'test', alg: 'RS256' };
  const issuer = 'https://auth.example.test/api/auth', audience = 'employee-provisioning';
  const verify = employeeServiceVerifier({ issuer, audience, clientId: 'vmms-worker', jwks: createLocalJWKSet({ keys: [key] }) });
  const sign = async (changes = {}, lifetime = 120) => new SignJWT({
    client_id: 'vmms-worker', scope: 'employee.invitations', ...changes,
  }).setProtectedHeader({ alg: 'RS256', kid: 'test', typ: 'at+jwt' }).setIssuer(issuer).setAudience(audience)
    .setSubject('vmms-worker').setIssuedAt().setExpirationTime(Math.floor(Date.now() / 1000) + lifetime).sign(privateKey);
  assert.deepEqual(await verify(`Bearer ${  await sign()}`), { subject: 'vmms-worker' });
  for (const token of [await sign({ client_id: 'other' }), await sign({ scope: 'admin' }), await sign({}, 600)]) {
    await assert.rejects(verify(`Bearer ${  token}`));
  }
  await assert.rejects(verify('Bearer invalid'));
});

test('verified session requires Google linkage and explicit subject mapping', async () => {
  const auth = { api: { getSession: async () => ({ session: { twoFactorVerified: true, twoFactorVerifiedAt: new Date() }, user: { id: 'user', email: 'head@example.test', emailVerified: true, twoFactorEnabled: true } }) } };
  const options = { auth, issuer: 'https://auth.example.test/api/auth', resolveSubject: async () => 'oidc-subject', hasGoogleAccount: async () => true };
  assert.deepEqual(await employeeVerifiedSession(options)({ headers: {} }), {
    issuer: options.issuer, subject: 'oidc-subject', email: 'head@example.test', emailVerified: true,
  });
  assert.equal(await employeeVerifiedSession({ ...options, auth: { api: { getSession: async () => ({ user: { id: 'user', emailVerified: true, twoFactorEnabled: false } }) } } })({ headers: {} }), null);
  assert.equal(await employeeVerifiedSession({ ...options, hasGoogleAccount: async () => false })({ headers: {} }), null);
  assert.equal(await employeeVerifiedSession({ ...options, resolveSubject: async () => null })({ headers: {} }), null);
});
