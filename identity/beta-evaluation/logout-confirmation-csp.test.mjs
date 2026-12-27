import { test } from 'node:test';
import assert from 'node:assert/strict';
import { allowVmmsLogoutConfirmationRedirect } from './logout-confirmation-csp.mjs';

const callback = 'https://vmms.raymond-gray.org/api/v1/auth/oidc/logout/callback';
const base = 'https://auth.raymond-gray.org/api/auth/oauth2/end-session';
const policy = 'default-src \'self\'; base-uri \'none\'; frame-ancestors \'none\'; form-action \'self\'; img-src \'self\'';
const response = (status = 200, type = 'text/html') => new Response('confirmation', {
  status, headers: { 'content-type': type, 'content-security-policy': policy, 'cache-control': 'no-store' }
});
function request(uri = callback, method = 'GET', origin = base) {
  const url = new URL(origin);
  url.searchParams.set('client_id', 'synthetic-client');
  url.searchParams.set('post_logout_redirect_uri', uri);
  return new Request(url, { method });
}

test('allows only the fixed VMMS callback origin on the confirmation page', async () => {
  const result = allowVmmsLogoutConfirmationRedirect(request(), response());
  assert.equal(result.headers.get('content-security-policy'), policy.replace('form-action \'self\';', 'form-action \'self\' https://vmms.raymond-gray.org;'));
  assert.equal(result.headers.get('cache-control'), 'no-store');
  assert.equal(await result.text(), 'confirmation');
});

test('leaves unrelated requests and errors unchanged', () => {
  const duplicate = new URL(request().url);
  duplicate.searchParams.append('post_logout_redirect_uri', callback);
  for (const req of [request('https://attacker.example/callback'), request(`${callback  }?extra=1`),
    request(callback, 'POST'), request(callback, 'GET', 'https://other.example/api/auth/oauth2/end-session'),
    request(callback, 'GET', 'https://auth.raymond-gray.org/api/auth/other'), new Request(duplicate)]) {
    assert.equal(allowVmmsLogoutConfirmationRedirect(req, response()).headers.get('content-security-policy'), policy);
  }
  for (const res of [response(400), response(200, 'application/json')]) {
    assert.equal(allowVmmsLogoutConfirmationRedirect(request(), res).headers.get('content-security-policy'), policy);
  }
});
