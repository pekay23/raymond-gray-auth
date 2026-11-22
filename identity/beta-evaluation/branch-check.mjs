import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { base32 } from '@better-auth/utils/base32';
import { createLocalJWKSet, jwtVerify } from 'jose';
import { createBranchEvaluationAuth } from './auth.mjs';
import { syntheticStepUpSchema } from './step-up.mjs';
import { createEvaluationHandler } from './handler.mjs';

// Synthetic records are intentionally retained on the isolated evaluation branch.
export async function runBranchCheck(connectionString, { skipMigrations = false } = {}) {
  const { auth, pool, close } = createBranchEvaluationAuth(connectionString, { requireMfa: true, clientPrivileges: async () => true });
  const origin = 'http://127.0.0.1:4300';
  const handle = createEvaluationHandler({ auth, pool, origin, digestKey: 'synthetic-evaluation-digest-key-only' });
  const post = (path, body, cookie = '') => handle(new Request(`${origin}/api/auth/${path}`, {
    method: 'POST', headers: { 'content-type': 'application/json', origin, cookie }, body: JSON.stringify(body),
  }));
  const cookies = response => response.headers.getSetCookie().map(value => value.split(';')[0]).join('; ');
  const expect = (condition, step) => { if (!condition) throw new Error(`Synthetic branch check failed: ${step}`); };
  try {
    const context = await auth.$context;
    if (!skipMigrations) await context.runMigrations();
    const stepUpTable = await pool.query('SELECT to_regclass(\'public.evaluation_step_up_attempts\') AS table_name');
    if (!stepUpTable.rows[0].table_name) await pool.query(syntheticStepUpSchema);
    console.error(skipMigrations ? 'Synthetic check: existing schema ready' : 'Synthetic check: migrations ready');
    const email = `evaluation-${randomUUID()}@example.test`;
    const password = 'synthetic-password-123';
    const matchToken = `synthetic-match-${randomUUID()}`;
    const newToken = `synthetic-new-${randomUUID()}`;
    const user = await context.internalAdapter.createUser({ name: 'Synthetic', email, emailVerified: true });
    await context.internalAdapter.createAccount({ userId: user.id, providerId: 'credential', accountId: user.id, password: await context.password.hash(password) });
    // A fake provider exercises Better Auth linking only; it does not test Google tokens or infrastructure.
    context.socialProviders.push({
      id: 'google', name: 'Synthetic provider', options: { disableSignUp: true, verifyIdToken: async token => [matchToken, newToken].includes(token) },
      accountSubject: ({ profile }) => profile.sub,
      getUserInfo: async ({ idToken }) => ({ user: { id: idToken, email: idToken === matchToken ? email : `unapproved-${randomUUID()}@example.test`, name: 'Synthetic', emailVerified: true }, data: { sub: idToken } }),
    });
    const firstLogin = await post('sign-in/email', { email, password });
    expect(firstLogin.status === 200, 'initial sign-in');
    const firstCookie = cookies(firstLogin);
    const socialInput = { provider: 'google', idToken: { token: matchToken } };
    const collision = await post('sign-in/social', socialInput);
    expect(collision.status === 401, 'same-email implicit link denied');
    const unapproved = await post('sign-in/social', { provider: 'google', idToken: { token: newToken } });
    expect(unapproved.status >= 400, 'unapproved social registration denied');
    expect((await post('link-social', socialInput, firstCookie)).status === 403, 'link without MFA denied');
    const client = await auth.api.adminCreateOAuthClient({ headers: new Headers({ cookie: firstCookie, origin }), body: {
      client_name: 'Synthetic VMMS', redirect_uris: ['https://vmms.example.test/api/v1/auth/oidc/callback'], token_endpoint_auth_method: 'client_secret_basic', grant_types: ['authorization_code'], response_types: ['code'], scope: 'openid', skip_consent: true, require_pkce: true,
    } });
    const verifier = randomBytes(32).toString('base64url');
    const params = new URLSearchParams({ response_type: 'code', client_id: client.client_id, redirect_uri: 'https://vmms.example.test/api/v1/auth/oidc/callback', scope: 'openid', state: 'synthetic-state', nonce: 'synthetic-nonce', code_challenge: createHash('sha256').update(verifier).digest('base64url'), code_challenge_method: 'S256' });
    const beforeMfa = await auth.handler(new Request(`${origin}/api/auth/oauth2/authorize?${params}`, { headers: { cookie: firstCookie } }));
    expect(beforeMfa.status === 302 && new URL(beforeMfa.headers.get('location'), origin).pathname === '/mfa', 'OIDC blocked without MFA');
    console.error('Synthetic check: OIDC gate ready');
    const enable = await post('two-factor/enable', { password }, cookies(firstLogin));
    expect(enable.status === 200, 'TOTP enrollment start');
    const { totpURI, backupCodes } = await enable.json();
    expect(Array.isArray(backupCodes) && backupCodes.length >= 5, 'recovery codes generated');
    const secret = new TextDecoder().decode(base32.decode(new URL(totpURI).searchParams.get('secret')));
    const enrollmentCode = (await auth.api.generateTOTP({ body: { secret } })).code;
    const enrollment = await post('two-factor/verify-totp', { code: enrollmentCode }, cookies(firstLogin));
    expect(enrollment.status === 200, 'TOTP enrollment verification');
    const login = await post('sign-in/email', { email, password });
    expect((await login.json()).twoFactorRedirect === true, 'MFA challenge');
    const pending = cookies(login);
    const pendingSession = await auth.handler(new Request(`${origin}/api/auth/get-session`, { headers: { cookie: pending } }));
    expect(await pendingSession.json() === null, 'pending session denied');
    const code = (await auth.api.generateTOTP({ body: { secret } })).code;
    const finish = await post('two-factor/verify-totp', { code }, pending);
    expect(finish.status === 200, 'TOTP challenge');
    console.error('Synthetic check: MFA verified');
    const verified = cookies(finish);
    const session = await auth.handler(new Request(`${origin}/api/auth/get-session`, { headers: { cookie: verified } }));
    const sessionData = await session.json();
    expect(sessionData?.user?.id === user.id, 'verified session');
    const explicitLinkInput = { provider: 'google', idToken: { token: newToken } };
    const link = await post('link-social', explicitLinkInput, verified);
    expect(link.status === 200, 'explicit authenticated social link with distinct email');
    const linked = await context.internalAdapter.findAccountByKey({ providerId: 'google', accountId: newToken });
    expect(linked?.userId === user.id, 'explicit link bound to approved account');
    const socialLogin = await post('sign-in/social', explicitLinkInput);
    expect(socialLogin.status === 200, 'linked social sign-in');
    const socialCookie = cookies(socialLogin);
    const socialSession = await (await auth.handler(new Request(`${origin}/api/auth/get-session`, { headers: { cookie: socialCookie } }))).json();
    expect(socialSession?.user?.id === user.id && socialSession.session.twoFactorVerified === false, 'social session bound without MFA');
    const socialAuthorization = await auth.handler(new Request(`${origin}/api/auth/oauth2/authorize?${params}`, { headers: { cookie: socialCookie } }));
    expect(new URL(socialAuthorization.headers.get('location'), origin).pathname === '/mfa', 'social session requires MFA');
    const authorization = await auth.handler(new Request(`${origin}/api/auth/oauth2/authorize?${params}`, { headers: { cookie: verified } }));
    const callback = new URL(authorization.headers.get('location'), origin);
    expect(authorization.status === 302 && callback.origin === 'https://vmms.example.test' && Boolean(callback.searchParams.get('code')), 'OIDC after MFA');
    const basic = Buffer.from(`${client.client_id}:${client.client_secret}`).toString('base64');
    const token = await auth.handler(new Request(`${origin}/api/auth/oauth2/token`, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded', authorization: `Basic ${basic}` }, body: new URLSearchParams({ grant_type: 'authorization_code', redirect_uri: 'https://vmms.example.test/api/v1/auth/oidc/callback', code: callback.searchParams.get('code'), code_verifier: verifier }) }));
    expect(token.status === 200, 'OIDC token exchange');
    const { id_token } = await token.json();
    const metadata = await (await auth.handler(new Request(`${origin}/api/auth/.well-known/openid-configuration`))).json();
    const keys = await (await auth.handler(new Request(metadata.jwks_uri))).json();
    const { payload } = await jwtVerify(id_token, createLocalJWKSet(keys), { issuer: metadata.issuer, audience: client.client_id });
    expect(payload.sub === user.id && payload.nonce === 'synthetic-nonce' && payload.acr === 'urn:raymond-gray:auth:mfa' && payload.amr?.includes('mfa'), 'verified OIDC MFA assurance');
    console.error('Synthetic check: OIDC token verified');
    const consentClient = await auth.api.adminCreateOAuthClient({ headers: new Headers({ cookie: verified, origin }), body: {
      client_name: 'Synthetic consent client', client_uri: 'https://consent.example.test', redirect_uris: ['https://consent.example.test/callback'], token_endpoint_auth_method: 'client_secret_basic', grant_types: ['authorization_code'], response_types: ['code'], scope: 'openid profile', skip_consent: false, require_pkce: true,
    } });
    const consentParams = new URLSearchParams({ response_type: 'code', client_id: consentClient.client_id, redirect_uri: 'https://consent.example.test/callback', scope: 'openid profile', state: 'consent-state', nonce: 'consent-nonce', code_challenge: createHash('sha256').update(verifier).digest('base64url'), code_challenge_method: 'S256' });
    const consentStart = await handle(new Request(`${origin}/api/auth/oauth2/authorize?${consentParams}`, { headers: { cookie: verified } }));
    const consentPage = new URL(consentStart.headers.get('location'), origin);
    expect(consentPage.pathname === '/consent', 'consent requested');
    const signedQuery = consentPage.search.slice(1);
    const details = await handle(new Request(`${origin}/api/auth/oauth2/public-client-prelogin`, { method: 'POST', headers: { cookie: verified, origin, 'content-type': 'application/json' }, body: JSON.stringify({ client_id: consentClient.client_id, oauth_query: signedQuery }) }));
    expect(details.status === 200, 'verified consent details');
    const detailsBody = await details.json();
    expect(detailsBody.client_name === 'Synthetic consent client' && detailsBody.client_uri === 'https://consent.example.test' && detailsBody.client_id === consentClient.client_id, `verified consent contents ${JSON.stringify(detailsBody)}`);
    const altered = new URLSearchParams(signedQuery); altered.set('redirect_uri', 'https://attacker.example.test/callback');
    const rejectedDetails = await handle(new Request(`${origin}/api/auth/oauth2/public-client-prelogin`, { method: 'POST', headers: { cookie: verified, origin, 'content-type': 'application/json' }, body: JSON.stringify({ client_id: consentClient.client_id, oauth_query: altered.toString() }) }));
    expect(rejectedDetails.status >= 400, 'tampered consent details denied');
    const accepted = await post('oauth2/consent', { accept: true, oauth_query: signedQuery }, verified);
    expect(accepted.status === 200, 'consent accepted');
    const consentResult = await accepted.json();
    const consentCallback = new URL(consentResult.url);
    expect(consentCallback.origin === 'https://consent.example.test' && Boolean(consentCallback.searchParams.get('code')) && consentCallback.searchParams.get('state') === 'consent-state', 'consent callback');
    // The linked fake-provider session has no MFA proof until the step-up succeeds.
    const stepUpCode = (await auth.api.generateTOTP({ body: { secret } })).code;
    const stepUp = await post('two-factor/verify-totp', { code: stepUpCode }, socialCookie);
    expect(stepUp.status === 403, 'direct existing-session TOTP denied');
    const afterStepUp = await auth.handler(new Request(`${origin}/api/auth/oauth2/authorize?${params}`, { headers: { cookie: socialCookie } }));
    expect(afterStepUp.status === 302 && new URL(afterStepUp.headers.get('location'), origin).pathname === '/mfa', 'existing-session MFA remains unmarked');
    const submitStepUp = (value, requestOrigin = origin) => handle(new Request(`${origin}/evaluation/step-up`, { method: 'POST', headers: { cookie: socialCookie, origin: requestOrigin, 'content-type': 'application/json' }, body: JSON.stringify({ code: value }) }));
    expect((await submitStepUp(stepUpCode, 'http://attacker.example.test')).status === 403, 'cross-origin step-up denied');
    const wrongCode = stepUpCode === '000000' ? '000001' : '000000';
    expect((await submitStepUp(wrongCode)).status === 403, 'wrong TOTP denied');
    const freshCode = (await auth.api.generateTOTP({ body: { secret } })).code;
    expect((await submitStepUp(freshCode)).status === 204, 'existing-session step-up');
    console.error('Synthetic check: step-up verified');
    const authorizedAfterStepUp = await auth.handler(new Request(`${origin}/api/auth/oauth2/authorize?${params}`, { headers: { cookie: socialCookie } }));
    if (new URL(authorizedAfterStepUp.headers.get('location'), origin).origin !== 'https://vmms.example.test') {
      const current = await auth.api.getSession({ headers: new Headers({ cookie: socialCookie }) });
      console.error('Synthetic check: step-up state', JSON.stringify({ status: authorizedAfterStepUp.status, path: new URL(authorizedAfterStepUp.headers.get('location'), origin).pathname, verified: current?.session?.twoFactorVerified, timestamp: current?.session?.twoFactorVerifiedAt }));
    }
    expect(new URL(authorizedAfterStepUp.headers.get('location'), origin).origin === 'https://vmms.example.test', 'OIDC enabled after step-up');
    await context.internalAdapter.updateUser(user.id, { twoFactorEnabled: false });
    const disabledFactor = await auth.handler(new Request(`${origin}/api/auth/oauth2/authorize?${params}`, { headers: { cookie: socialCookie } }));
    expect(new URL(disabledFactor.headers.get('location'), origin).pathname === '/mfa', 'disabled factor denied');
    await context.internalAdapter.updateUser(user.id, { twoFactorEnabled: true });
    await context.internalAdapter.updateSession(socialSession.session.token, { twoFactorVerifiedAt: new Date(Date.now() - 16 * 60 * 1000) });
    const expired = await auth.handler(new Request(`${origin}/api/auth/oauth2/authorize?${params}`, { headers: { cookie: socialCookie } }));
    expect(new URL(expired.headers.get('location'), origin).pathname === '/mfa', 'expired MFA denied');
    await context.internalAdapter.updateSession(socialSession.session.token, { twoFactorVerified: false });
    expect((await submitStepUp(freshCode)).status === 403, 'step-up code replay denied');
    const concurrent = await Promise.all(Array.from({ length: 4 }, () => submitStepUp(wrongCode)));
    expect(concurrent.filter(response => response.status === 403).length === 2 && concurrent.filter(response => response.status === 429).length === 2, 'concurrent step-up limit');
    expect((await submitStepUp(wrongCode)).status === 429, 'step-up attempt limit');
    const logout = await post('sign-out', {}, verified);
    expect(logout.status === 200, 'sign-out');
    const afterLogout = await auth.handler(new Request(`${origin}/api/auth/get-session`, { headers: { cookie: verified } }));
    expect(await afterLogout.json() === null, 'session revoked');
    const recoveryLogin = await post('sign-in/email', { email, password });
    expect((await recoveryLogin.json()).twoFactorRedirect === true, 'recovery-code login challenge');
    const recoveryCookie = cookies(recoveryLogin);
    const recovered = await post('two-factor/verify-backup-code', { code: backupCodes[0] }, recoveryCookie);
    expect(recovered.status === 200, 'one-time recovery code sign-in');
    const recoverySession = await auth.handler(new Request(`${origin}/api/auth/get-session`, { headers: { cookie: cookies(recovered) } }));
    expect((await recoverySession.json())?.session?.twoFactorVerified === true, 'recovery code creates verified MFA session');
    const replayedRecovery = await post('two-factor/verify-backup-code', { code: backupCodes[0] }, recoveryCookie);
    expect(replayedRecovery.status >= 400, 'recovery code replay denied');
    return { schemaReady: true, migrationsApplied: !skipMigrations, implicitLinkDenied: true, unapprovedSocialDenied: true, explicitLink: true, explicitCrossEmailLink: true, socialMfaGate: true, passwordMfa: true, recoveryCodes: true, recoveryReplayDenied: true, oidcMfaGate: true, oidcMfaAssurance: true, verifiedConsent: true, consentTamperDenied: true, existingSessionStepUp: true, directBypassDenied: true, disabledFactorDenied: true, freshnessEnforced: true, replayDenied: true, concurrentAttemptLimit: true, localLogout: true };
  } finally {
    await close();
  }
}
