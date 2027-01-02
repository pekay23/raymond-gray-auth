import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { runInNewContext } from 'node:vm';

const source = await readFile(new URL('./web/client/sign-in.js', import.meta.url), 'utf8');
const start = source.indexOf('async function continueAuthorization()');
const end = source.indexOf('\nfunction bind(', start);
assert.ok(start >= 0 && end > start);
const continuation = source.slice(start, end);

async function runLanding({ account = false, admin = false, oauth = '' } = {}) {
  const elements = new Map();
  const destinations = [];
  const calls = [];
  const get = id => {
    if (!elements.has(id)) elements.set(id, { hidden: false, textContent: '' });
    return elements.get(id);
  };
  const document = { title: '' };
  await runInNewContext(`${continuation}\ncontinueAuthorization()`, {
    document, $: get, returnToAccount: account, returnToAdmin: admin, oauthQuery: oauth, query: oauth,
    location: { assign: url => destinations.push(url) },
    followProviderRedirect: async url => destinations.push(url),
    call: async (path, body) => { calls.push({ path, body }); return { url: 'https://portal.example.test/callback' }; },
  });
  return { elements, destinations, calls, title: document.title };
}

test('standalone sign-in opens the account without requiring factor enrollment', async () => {
  assert.deepEqual((await runLanding()).destinations, ['/account']);
});

test('explicit account and admin navigation and OIDC continuation remain separate', async () => {
  assert.deepEqual((await runLanding({ account: true })).destinations, ['/account']);
  assert.deepEqual((await runLanding({ admin: true })).destinations, ['/admin']);
  const result = await runLanding({ admin: true, oauth: 'client_id=vmms&redirect_uri=callback' });
  assert.equal(result.calls[0].path, '/api/auth/oauth2/continue');
  assert.deepEqual(result.destinations, ['https://portal.example.test/callback']);
});

const stateStart = source.indexOf('function freshMfa(');
const stateEnd = source.indexOf('function requestedMfa(', stateStart);
assert.ok(stateStart >= 0 && stateEnd > stateStart);
const decideMfaScreen = runInNewContext(`${source.slice(stateStart, stateEnd)}\ndecideMfaScreen`, { Date });
test('factor screens follow verified session capability and explicit assurance intent', () => {
  const ordinary = { user: { twoFactorEnabled: false }, session: {} };
  const enrolled = { user: { twoFactorEnabled: true }, session: { twoFactorVerified: false } };
  const fresh = { ...enrolled, session: { twoFactorVerified: true, twoFactorVerifiedAt: new Date() } };
  const stale = { ...enrolled, session: { twoFactorVerified: true, twoFactorVerifiedAt: new Date(Date.now() - 600001) } };
  const cases = [
    [null, null, false, false, 'restart'],
    [null, 'social', false, false, 'restart'],
    [null, 'challenge', false, false, 'challenge'],
    [ordinary, null, false, false, 'continue'],
    [ordinary, 'social', false, false, 'continue'],
    [ordinary, null, true, false, 'enroll'],
    [ordinary, null, true, true, 'enroll'],
    [enrolled, 'passkey', false, false, 'verify'],
    [enrolled, null, true, false, 'verify'],
    [stale, null, true, false, 'verify'],
    [fresh, null, true, false, 'continue'],
    [fresh, null, true, true, 'verify'],
  ];
  for (const [session, pending, protectedIntent, setup, expected] of cases) {
    assert.equal(decideMfaScreen(session, pending, protectedIntent, setup), expected);
  }
});
