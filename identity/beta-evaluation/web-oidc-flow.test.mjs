import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { chromium } from 'playwright';
import { PGlite } from '@electric-sql/pglite';
import { PGLiteSocketServer } from '@electric-sql/pglite-socket';
import { base32 } from '@better-auth/utils/base32';
import { createOTP } from '@better-auth/utils/otp';
import { createLocalJWKSet, jwtVerify } from 'jose';
import { createEvaluationAuth } from './auth.mjs';
import { createEvaluationHandler } from './handler.mjs';
import { syntheticStepUpSchema } from './step-up.mjs';
import { sharedAssets } from './asset-manifest.mjs';

for (const mode of ['manual', 'automatic', 'declined', 'unenrolled', 'vmms-advisory', 'essential', 'passkey', 'revoked']) test(`isolated browser completes ${mode} OIDC handoff, rejects replay and denies missing realm grant`, { timeout: 120000 }, async () => {
  const db = await PGlite.create();
  const socket = new PGLiteSocketServer({ db, host: '127.0.0.1', port: 55461 });
  let service, handler, browser, origin, socketStarted = false;
  const server = createServer(async (incoming, outgoing) => {
    try {
      if (!origin || incoming.headers.host !== new URL(origin).host) return outgoing.writeHead(400).end();
      const url = new URL(incoming.url, origin);
      if (incoming.method === 'GET' && url.pathname === '/auth-error') {
        outgoing.setHeader('content-type', 'text/html; charset=utf-8');
        return outgoing.end(await readFile(new URL('./web/auth-error.html', import.meta.url)));
      }
      if (incoming.method === 'GET' && ['/sign-in', '/mfa', '/consent', '/account'].includes(url.pathname)) {
        outgoing.setHeader('content-type', 'text/html; charset=utf-8');
        return outgoing.end(await readFile(new URL('./web/index.html', import.meta.url)));
      }
      if (incoming.method === 'GET' && sharedAssets.has(url.pathname)) {
        const [path, type] = sharedAssets.get(url.pathname);
        const source = ['admin.js', 'sign-in.js', 'portal.js', 'auth-shell.css'].includes(path.split('/').at(-1))
          ? `web/client/${path.split('/').at(-1)}` : path;
        outgoing.setHeader('content-type', type);
        return outgoing.end(await readFile(new URL(source, import.meta.url)));
      }
      if (!url.pathname.startsWith('/api/auth/')) return outgoing.writeHead(404).end();
      const chunks = [];
      for await (const chunk of incoming) chunks.push(chunk);
      const body = Buffer.concat(chunks);
      const response = await handler(new Request(url, {
        method: incoming.method, headers: incoming.headers, ...(body.length ? { body } : {}),
      }));
      outgoing.statusCode = response.status;
      for (const [key, value] of response.headers) if (key !== 'set-cookie') outgoing.setHeader(key, value);
      const cookies = response.headers.getSetCookie();
      if (cookies.length) outgoing.setHeader('set-cookie', cookies);
      outgoing.end(Buffer.from(await response.arrayBuffer()));
    } catch { outgoing.writeHead(500).end(); }
  });
  try {
    await socket.start(); socketStarted = true;
    await new Promise((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve); });
    origin = `http://localhost:${server.address().port}`;
    service = createEvaluationAuth({
      IDENTITY_EVALUATION_ORIGIN: origin,
      IDENTITY_EVALUATION_DATABASE_URL: 'postgresql://synthetic:synthetic@127.0.0.1:55461/identity_evaluation',
    }, { requireMfa: true, clientPrivileges: async () => true });
    const context = await service.auth.$context;
    await context.runMigrations();
    await service.pool.query(syntheticStepUpSchema);
    await service.pool.query(await readFile(new URL('./migrations/002_identity_control_plane.sql', import.meta.url), 'utf8'));
    const user = await context.internalAdapter.createUser({ name: 'Synthetic', email: 'oidc@example.test', emailVerified: true });
    await context.internalAdapter.createAccount({ userId: user.id, providerId: 'credential', accountId: user.id, password: await context.password.hash('synthetic-oidc-password') });
    await context.adapter.create({ model: 'oauthClient', data: {
      clientId: 'synthetic-browser-client', redirectUris: [`${origin}/evaluation/callback`],
      tokenEndpointAuthMethod: 'none', applicationType: 'native', grantTypes: ['authorization_code'], responseTypes: ['code'],
      scopes: ['openid', 'profile'], skipConsent: false, requirePKCE: true, name: 'Synthetic workshop application',
    } });
    await service.pool.query('insert into "managedRealm" (id,slug,name,"createdBy") values ($1,$2,$3,$4)', ['synthetic-realm', 'synthetic-realm', 'Synthetic realm', user.id]);
    await service.pool.query('insert into "managedRealmClient" ("realmId","clientId","createdBy") values ($1,$2,$3)', ['synthetic-realm', 'synthetic-browser-client', user.id]);
    await service.pool.query('insert into "managedRealmMembership" ("realmId","userId","createdBy") values ($1,$2,$3)', ['synthetic-realm', user.id, user.id]);
    handler = createEvaluationHandler({ auth: service.auth, pool: service.pool, origin, ownerEmail: 'oidc@example.test', digestKey: 'synthetic-browser-test-digest', availablePasskeys: true });
    const postAuth = (path, body, cookie = '') => service.auth.handler(new Request(`${origin}/api/auth/${path}`, {
      method: 'POST', headers: { origin, cookie, 'content-type': 'application/json' }, body: JSON.stringify(body),
    }));
    const cookies = response => response.headers.getSetCookie().map(value => value.split(';')[0]).join('; ');
    let secret;
    if (!['unenrolled', 'vmms-advisory', 'essential'].includes(mode)) {
      const initial = await postAuth('sign-in/email', { email: 'oidc@example.test', password: 'synthetic-oidc-password' });
      assert.equal(initial.status, 200);
      const enrollment = await postAuth('two-factor/enable', { password: 'synthetic-oidc-password' }, cookies(initial));
      assert.equal(enrollment.status, 200);
      const { totpURI } = await enrollment.json();
      secret = new TextDecoder().decode(base32.decode(new URL(totpURI).searchParams.get('secret')));
      assert.equal((await postAuth('two-factor/verify-totp', { code: await createOTP(secret).totp() }, cookies(initial))).status, 200);
    }
    const macChrome = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
    browser = await chromium.launch({ executablePath: existsSync(macChrome) ? macChrome : undefined });
    const page = await browser.newPage();
    if (mode === 'manual') await page.clock.install();
    if (mode === 'passkey') {
      const cdp = await page.context().newCDPSession(page);
      await cdp.send('WebAuthn.enable', { enableUI: false });
      await cdp.send('WebAuthn.addVirtualAuthenticator', { options: {
        protocol: 'ctap2', ctap2Version: 'ctap2_1', transport: 'internal', hasResidentKey: true,
        hasUserVerification: true, isUserVerified: true, automaticPresenceSimulation: true,
      } });
      await page.goto(`${origin}/sign-in?returnTo=%2Faccount`);
      await page.locator('#email').fill('oidc@example.test');
      await page.locator('#password').fill('synthetic-oidc-password');
      await page.locator('#login button[type=submit]').click();
      await page.locator('#code').fill(await createOTP(secret).totp());
      await page.getByRole('button', { name: 'Verify and continue' }).click();
      await page.waitForURL('**/account*');
      await page.goto(`${origin}/account#methods`);
      await page.locator('#passkey-name').fill('Workshop device');
      await page.getByRole('button', { name: 'Add a passkey' }).click();
      await page.locator('#passkey-list').getByText('Workshop device').waitFor();
      await page.context().clearCookies();
    }
    const verifier = randomBytes(32).toString('base64url');
    const params = new URLSearchParams({ response_type: 'code', client_id: 'synthetic-browser-client', redirect_uri: `${origin}/evaluation/callback`, scope: 'openid profile', state: 'browser-state', nonce: 'browser-nonce', code_challenge: createHash('sha256').update(verifier).digest('base64url'), code_challenge_method: 'S256', acr_values: 'urn:raymond-gray:auth:mfa' });
    if (mode === 'essential') params.set('claims', JSON.stringify({ id_token: { acr: { essential: true, values: ['urn:raymond-gray:auth:mfa'] } } }));
    if (['automatic', 'revoked', 'vmms-advisory', 'essential'].includes(mode)) { params.set('prompt', 'login'); params.set('max_age', '300'); }
    const authorize = `${origin}/api/auth/oauth2/authorize?${params}`;
    await page.route('**/evaluation/callback?*', route => route.fulfill({ status: 200, body: 'Synthetic callback' }));
    if (mode === 'manual') {
      const invalid = new URLSearchParams(params);
      invalid.set('redirect_uri', 'https://example.test/callback');
      await page.goto(`${origin}/api/auth/oauth2/authorize?${invalid}`);
      await page.getByRole('heading', { name: 'Sign-in request unavailable' }).waitFor();
      assert.equal(new URL(page.url()).pathname, '/auth-error');
      assert.equal(await page.getByRole('link', { name: 'Return to sign in' }).getAttribute('href'), '/sign-in');
    }
    const forged = new URLSearchParams({ client_id: 'synthetic-browser-client', redirect_uri: `${origin}/evaluation/callback` });
    await page.goto(`${origin}/sign-in?${forged}`);
    await page.locator('#request-context').waitFor({ state: 'visible' });
    assert.match(await page.locator('#request-context').innerText(), /could not be verified/);
    assert.equal(await page.locator('#login').isVisible(), false);
    await page.goto(authorize);
    await page.locator('#request-context').waitFor({ state: 'visible' });
    assert.match(await page.locator('#request-app').innerText(), /Synthetic workshop application/);
    assert.equal(await page.locator('#request-host').innerText(), new URL(origin).host);
    if (mode === 'passkey') {
      await page.locator('#passkey-sign-in').click();
      // Preserve the enrolled authenticator preference without claiming that
      // passkey authentication alone met the TOTP assurance contract.
      await page.locator('#code').waitFor({ state: 'visible' });
      await page.locator('#code').fill(await createOTP(secret).totp());
      await page.getByRole('button', { name: 'Verify and continue' }).click();
    } else {
      await page.locator('#email').fill('oidc@example.test');
      await page.locator('#password').fill('synthetic-oidc-password');
      await page.getByRole('button', { name: 'Sign in', exact: true }).click();
      if (mode === 'essential') {
        await page.locator('#enroll').waitFor({ state: 'visible' });
        assert.equal(await page.locator('#verify').isVisible(), false);
        await page.locator('#enroll-password').fill('synthetic-oidc-password');
        await page.locator('#enroll button[type=submit]').click();
        await page.locator('#setup').waitFor({ state: 'visible' });
        secret = new TextDecoder().decode(base32.decode(await page.locator('#setup-key').textContent()));
        await page.locator('#setup-code').fill(await createOTP(secret).totp());
        await page.locator('#confirm button[type=submit]').click();
        await page.locator('#backup-codes-saved').check();
        await page.locator('#finish-enrollment').click();
        if (await page.locator('#verify').isVisible()) {
          await page.locator('#code').fill(await createOTP(secret).totp());
          await page.getByRole('button', { name: 'Verify and continue' }).click();
        }
      } else if (!['unenrolled', 'vmms-advisory'].includes(mode)) {
        await page.locator('#code').waitFor({ state: 'visible', timeout: 20000 });
        if (mode === 'revoked') await service.pool.query('delete from "managedRealmMembership" where "userId"=$1', [user.id]);
        if (mode === 'automatic') {
          await page.route('**/api/auth/two-factor/verify-totp', async route => {
            await page.getByRole('status').filter({ hasText: 'Checking your code' }).waitFor({ timeout: 3000 });
            assert.ok(await page.locator('#code').isDisabled());
            await route.continue();
          });
        }
        await page.locator('#code').fill(await createOTP(secret).totp());
        await page.getByRole('button', { name: 'Verify and continue' }).click();
      }
    }
    if (mode === 'revoked') {
      await page.locator('#message').waitFor({ timeout: 5000 });
      assert.equal(new URL(page.url()).pathname, '/mfa');
      assert.equal(await page.locator('#handoff').isVisible(), false);
      return;
    }
    await page.waitForFunction(() => document.querySelector('#consent-description')?.textContent !== 'Checking application details…');
    assert.match(await page.locator('#consent-description').innerText(), /Synthetic workshop application/);
    await page.getByRole('button', { name: mode === 'declined' ? 'Decline' : 'Allow', exact: true }).click();
    await page.locator('#handoff').waitFor({ state: 'visible' });
    assert.match(await page.locator('#handoff-status').innerText(), /automatically/);
    assert.match(await page.locator('#handoff-link').getAttribute('href'), /evaluation\/callback\?/);
    if (mode === 'manual') {
      await page.getByRole('button', { name: 'Pause automatic redirect' }).focus();
      await page.keyboard.press('Enter');
      await page.getByText('Automatic redirect paused. Continue when you are ready.').waitFor();
      assert.equal(await page.locator('#handoff-link').evaluate(element => element === document.activeElement), true);
      await page.clock.fastForward(6000);
      assert.notEqual(new URL(page.url()).pathname, '/evaluation/callback');
    }
    if (mode !== 'automatic') await page.locator('#handoff-link').click();
    await page.waitForURL('**/evaluation/callback?*', { timeout: 15000 });
    const callback = new URL(page.url());
    assert.equal(callback.searchParams.get('state'), 'browser-state');
    if (mode === 'declined') {
      assert.ok(callback.searchParams.get('error'));
      assert.equal(callback.searchParams.has('code'), false);
      return;
    }
    const code = callback.searchParams.get('code');
    assert.ok(code);
    const exchange = (codeVerifier = verifier) => fetch(`${origin}/api/auth/oauth2/token`, {
      method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ grant_type: 'authorization_code', client_id: 'synthetic-browser-client', redirect_uri: `${origin}/evaluation/callback`, code, code_verifier: codeVerifier }),
    });
    assert.notEqual((await exchange(randomBytes(32).toString('base64url'))).status, 200);
    const token = await exchange();
    assert.equal(token.status, 200);
    const { id_token } = await token.json();
    const metadata = await (await fetch(`${origin}/api/auth/.well-known/openid-configuration`)).json();
    const keys = await (await fetch(metadata.jwks_uri)).json();
    const { payload } = await jwtVerify(id_token, createLocalJWKSet(keys), { issuer: metadata.issuer, audience: 'synthetic-browser-client' });
    assert.equal(payload.nonce, 'browser-nonce');
    if (mode === 'vmms-advisory') {
      // The existing VMMS verifier rejects this signed token for step-up.
      assert.notEqual(payload.acr, 'urn:raymond-gray:auth:mfa');
      assert.ok(!payload.amr?.includes('mfa'));
    }
    assert.equal(payload.acr, ['unenrolled', 'vmms-advisory'].includes(mode) ? '0' : 'urn:raymond-gray:auth:mfa');
    assert.notEqual((await exchange()).status, 200);
    await service.pool.query('delete from "managedRealmMembership" where "realmId"=$1 and "userId"=$2', ['synthetic-realm', user.id]);
    const denied = await page.goto(authorize);
    assert.equal(denied.status(), 403);
    if (mode === 'manual') {
      await service.pool.query('insert into "managedRealmMembership" ("realmId","userId","createdBy") values ($1,$2,$3)', ['synthetic-realm', user.id, user.id]);
      const cookies = await page.context().cookies(origin);
      const headers = new Headers({ origin, 'content-type': 'application/json', cookie: cookies.map(({ name, value }) => `${name}=${value}`).join('; ') });
      const creation = await handler(new Request(`${origin}/api/auth/admin/oauth2/create-client`, {
        method: 'POST', headers, body: JSON.stringify({
          client_name: 'Synthetic rotation client', redirect_uris: ['https://rotation.example.test/callback'],
          token_endpoint_auth_method: 'client_secret_basic', application_type: 'web',
          grant_types: ['authorization_code'], response_types: ['code'], scope: 'openid profile email',
          require_pkce: true, enable_end_session: true, skip_consent: false,
        }),
      }));
      if (!creation.ok) throw new Error(`Synthetic creation rejected: ${(await creation.json().catch(() => ({}))).error || creation.status}`);
      const client = await creation.json();
      const audit = await service.pool.query('select action from "managedIdentityAudit" where "actorId"=$1 and action in ($2,$3)', [user.id, 'client.creation_requested', 'client.created']);
      assert.deepEqual(audit.rows.map(row => row.action).sort(), ['client.created', 'client.creation_requested']);
      assert.ok(client.client_secret);
      const rotated = await service.auth.api.rotateClientSecret({ headers, body: { client_id: client.client_id } });
      assert.ok(rotated.client_secret);
      assert.notEqual(rotated.client_secret, client.client_secret);
      await service.pool.query('insert into "managedRealmClient" ("realmId","clientId","createdBy") values ($1,$2,$3)', ['synthetic-realm', client.client_id, user.id]);
      await page.route('https://rotation.example.test/callback?*', route => route.fulfill({ status: 200, body: 'Synthetic callback' }));
      const rotationParams = new URLSearchParams(params);
      rotationParams.set('redirect_uri', 'https://rotation.example.test/callback');
      rotationParams.set('client_id', client.client_id);
      await page.goto(`${origin}/api/auth/oauth2/authorize?${rotationParams}`);
      await page.locator('#consent').waitFor({ state: 'visible' });
      try {
        await page.waitForFunction(() => document.querySelector('#consent-description')?.textContent !== 'Checking application details…', { timeout: 8000 });
      } catch (error) {
        throw new Error(`Consent not reached: ${new URL(page.url()).pathname}; ${await page.locator('#heading').textContent().catch(() => '')}; ${await page.locator('#message').textContent().catch(() => '')}`, { cause: error });
      }
      await page.getByRole('button', { name: 'Allow', exact: true }).click();
      await page.locator('#handoff').waitFor({ state: 'visible' });
      await page.locator('#handoff-link').click();
      await page.waitForURL('https://rotation.example.test/callback?*');
      const rotationCode = new URL(page.url()).searchParams.get('code');
      assert.ok(rotationCode);
      const authenticate = secret => fetch(`${origin}/api/auth/oauth2/token`, {
        method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded', authorization: `Basic ${Buffer.from(`${client.client_id}:${secret}`).toString('base64')}` },
        body: new URLSearchParams({ grant_type: 'authorization_code', redirect_uri: 'https://rotation.example.test/callback', code: rotationCode, code_verifier: verifier }),
      });
      const rejected = await authenticate(client.client_secret);
      assert.notEqual(rejected.status, 200);
      assert.equal((await rejected.json()).error, 'invalid_client');
      assert.equal((await authenticate(rotated.client_secret)).status, 200);
    }

  } finally {
    if (browser) await browser.close();
    await new Promise(resolve => server.close(resolve));
    if (service) await service.close();
    if (socketStarted) await socket.stop();
    await db.close();
  }
});
