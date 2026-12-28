import { test } from 'node:test';
import assert from 'node:assert/strict';
import { requestCallback, providerDestination } from './public/assets/redirect-handoff.mjs';

const issuer = 'https://auth.example.test';
const query = uri => new URLSearchParams({ client_id: 'app', redirect_uri: uri });

test('only unambiguous secure callback requests are accepted', () => {
  assert.equal(requestCallback(query('https://app.example.test/cb'), issuer).host, 'app.example.test');
  for (const uri of ['http://app.example.test/cb', 'https://user@app.example.test/cb', 'https://app.example.test/cb#fragment', 'https://*.example.test/cb', 'javascript:alert(1)', '/relative']) {
    assert.equal(requestCallback(query(uri), issuer), null, uri);
  }
  const duplicate = query('https://app.example.test/cb');
  duplicate.append('client_id', 'other');
  assert.equal(requestCallback(duplicate, issuer), null);
  duplicate.delete('client_id');
  assert.equal(requestCallback(duplicate, issuer), null);
  assert.ok(requestCallback(query('http://localhost:1234/cb'), 'http://localhost:4300'));
  assert.equal(requestCallback(query('http://localhost:1234/cb'), issuer), null);
});

test('provider returns must match the requested callback and contain one result', () => {
  const callback = requestCallback(query('https://app.example.test/cb?tenant=one'), issuer);
  const resolve = value => providerDestination(value, callback, issuer);
  assert.equal(resolve('https://app.example.test/cb?tenant=one&code=abc&state=xyz').kind, 'callback');
  assert.equal(resolve('https://app.example.test/cb?tenant=one&error=access_denied').kind, 'callback');
  for (const value of [
    'https://evil.example.test/cb?tenant=one&code=abc',
    'https://app.example.test/other?tenant=one&code=abc',
    'https://app.example.test/cb?tenant=two&code=abc',
    'https://app.example.test/cb?tenant=one',
    'https://app.example.test/cb?tenant=one&code=a&code=b',
    'https://app.example.test/cb?tenant=one&code=a&error=denied',
    'https://app.example.test/cb?tenant=one&code=a#fragment',
    'https://user@app.example.test/cb?tenant=one&code=a',
    '//evil.example.test/mfa', 'javascript:alert(1)', '/admin',
  ]) assert.equal(resolve(value), null, value);
  for (const path of ['/mfa', '/consent', '/api/auth/oauth2/authorize']) assert.equal(resolve(path).kind, 'provider');
});
