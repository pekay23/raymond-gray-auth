import test from 'node:test';
import assert from 'node:assert/strict';
import { generateKeyPair, exportJWK, createLocalJWKSet, SignJWT } from 'jose';
import { ServiceTokenVerifier } from '../src/service-auth.mjs';

const issuer = 'http://127.0.0.1:8188/realms/provisioning-stage';
const callerClientId = 'vmms-worker-stage';
const audience = 'raymond-gray-auth-provisioning';

async function setup() {
  const { publicKey, privateKey } = await generateKeyPair('RS256');
  const jwk = await exportJWK(publicKey);
  jwk.kid = 'stage-key';
  jwk.alg = 'RS256';
  const verifier = new ServiceTokenVerifier({ issuer, audience, callerClientId, requiredRole: 'identity.invite', jwks: createLocalJWKSet({ keys: [jwk] }) });
  const token = (claims = {}, lifetime = '2m') => {
    const { iss: tokenIssuer, aud: tokenAudience, ...otherClaims } = claims;
    return new SignJWT({
      azp: callerClientId,
      resource_access: { [callerClientId]: { roles: ['identity.invite'] } },
      ...otherClaims,
    }).setProtectedHeader({ alg: 'RS256', kid: 'stage-key' }).setIssuer(tokenIssuer ?? issuer).setAudience(tokenAudience ?? audience).setSubject('synthetic-service-account')
      .setIssuedAt().setExpirationTime(lifetime).sign(privateKey);
  };
  return { verifier, token };
}

test('accepts only the configured issuer, audience, client and provisioning role', async () => {
  const { verifier, token } = await setup();
  assert.deepEqual(await verifier.verify(`Bearer ${await token()}`), { subject: 'synthetic-service-account' });
  await assert.rejects(verifier.verify('Basic synthetic'));
  await assert.rejects(verifier.verify(`Bearer ${await token({ azp: 'other-client' })}`));
  await assert.rejects(verifier.verify(`Bearer ${await token({ resource_access: { [callerClientId]: { roles: [] } } })}`));
  await assert.rejects(verifier.verify(`Bearer ${await token({ iss: 'https://auth.raymond-gray.org' })}`));
  assert.deepEqual(await verifier.verify(`Bearer ${await token({ aud: [audience, 'account'] })}`), { subject: 'synthetic-service-account' });
  await assert.rejects(verifier.verify(`Bearer ${await token({ aud: ['account'] })}`));
  await assert.rejects(verifier.verify(`Bearer ${await token({}, '10m')}`));
});
