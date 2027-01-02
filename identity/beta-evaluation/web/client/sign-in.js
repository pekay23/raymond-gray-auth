const $ = id => document.getElementById(id);
const query = location.search.slice(1);
const searchParams = new URLSearchParams(location.search);
const returnToAccount = searchParams.get('returnTo') === '/account';
const returnToAdmin = searchParams.get('returnTo') === '/admin';
const oauthQuery = searchParams.has('client_id') && searchParams.has('redirect_uri') ? query : '';
const path = location.pathname;
const pageNames = {
  '/forgot-password': 'Request a password reset',
  '/reset-password': 'Reset password',
  '/mfa': 'Verify your identity',
  '/consent': 'Review sign-in request',
  '/account': 'Your account',
};
if (pageNames[path]) document.title = `${pageNames[path]  } | Raymond Gray`;
const message = $('message');
let pendingBackupCodes = [];
const showError = text => {
  if (message.querySelector('a') && text.startsWith('Your sign-in challenge')) return;
  message.textContent = text; message.hidden = false;
};
const clearError = () => { message.hidden = true; message.textContent = ''; };
const go = route => location.assign(`${route}${location.search}`);
async function call(route, body) {
  const response = await fetch(route, { method: 'POST', credentials: 'same-origin', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  const data = response.status === 204 ? {} : await response.json().catch(() => ({}));
  if (!response.ok) {
    if (data.code === 'INVALID_CODE') throw new Error('The authenticator code was not accepted. Check the account in your authenticator and try the next code.');
    if (data.code === 'INVALID_BACKUP_CODE') throw new Error('That recovery code was not accepted. It may have already been used.');
    if (data.code === 'INVALID_TWO_FACTOR_COOKIE') {
      for (const id of ['verify', 'backup-verify', 'use-backup-code']) $(id).hidden = true;
      const restart = document.createElement('a');
      restart.className = 'primary';
      restart.href = `/sign-in${  oauthQuery ? `?${  oauthQuery}` : ''}`;
      restart.textContent = 'Start sign-in again';
      $('message').replaceChildren(document.createTextNode('Your sign-in challenge has expired or is missing. Start a new sign-in to enter your code. '), restart);
      $('message').hidden = false;
      throw new Error('Your sign-in challenge has expired or is missing. Start a new sign-in to enter your code.');
    }
    if (response.status === 429) throw new Error('Too many attempts. Wait before trying again.');
    throw new Error('We could not complete that request. Check your details and try again.');
  }
  return data;
}
async function session() {
  const response = await fetch('/api/auth/get-session', { credentials: 'same-origin', cache: 'no-store' });
  if (!response.ok) throw new Error('We could not check your session. Please try again.');
  return response.json();
}
// This state controls presentation only. Authentication and assurance are
// always checked by the server, including the signed two-factor cookie.
const pendingKey = 'rg.pending-two-factor';
function markPending(kind = 'challenge') {
  try { sessionStorage.setItem(pendingKey, JSON.stringify({ at: Date.now(), query, kind })); } catch {}
}
function pendingChallenge() {
  try {
    const value = JSON.parse(sessionStorage.getItem(pendingKey) || 'null');
    return value && value.query === query && Date.now() - value.at >= 0 && Date.now() - value.at < 300000 ? value.kind : null;
  } catch { return false; }
}
function clearPending() { try { sessionStorage.removeItem(pendingKey); } catch {} }
function freshMfa(current) {
  const at = new Date(current?.session?.twoFactorVerifiedAt).getTime();
  return current?.user?.twoFactorEnabled === true && current?.session?.twoFactorVerified === true
    && Number.isFinite(at) && at <= Date.now() + 30000 && at > Date.now() - 600000;
}
// Presentation state only. A pending challenge marker cannot establish a session.
function decideMfaScreen(current, pending, protectedIntent, setup) {
  if (!current?.user) return pending === 'challenge' ? 'challenge' : 'restart';
  if (['social', 'passkey'].includes(pending) && current.user.twoFactorEnabled && !freshMfa(current)) return 'verify';
  if (!protectedIntent || (freshMfa(current) && !setup)) return 'continue';
  return current.user.twoFactorEnabled ? 'verify' : 'enroll';
}
function requestedMfa() {
  if (!oauthQuery) return false;
  const level = 'urn:raymond-gray:auth:mfa';
  // acr_values is a voluntary preference. Only an essential claim requires step-up.
  try {
    const acr = JSON.parse(searchParams.get('claims') || '{}')?.id_token?.acr;
    return acr?.essential === true && (acr.value === level || Array.isArray(acr.values) && acr.values.includes(level));
  } catch { return false; }
}
async function continueAuthorization() {
  if (!oauthQuery && returnToAdmin) { location.assign('/admin'); return; }
  if (!oauthQuery) { location.assign('/account'); return; }
  const result = await call('/api/auth/oauth2/continue', { postLogin: true, oauth_query: query });
  if (result.url) await followProviderRedirect(result.url);
  else throw new Error('We could not continue. Return to the application and try again.');
}
async function finishPrimarySignIn() {
  if (requestedMfa()) { go('/mfa'); return; }
  await continueAuthorization();
}
async function finishPasskeySignIn(verifiedResult) {
  // An enrolled authenticator preference and requested assurance require
  // server session state. A passkey alone is never labelled TOTP MFA.
  const current = verifiedResult?.user && typeof verifiedResult.user.twoFactorEnabled === 'boolean' ? verifiedResult : await session();
  if (!current?.user) throw new Error('Your sign-in session could not be verified. Try again.');
  if (!freshMfa(current) && (current.user.twoFactorEnabled || requestedMfa())) { markPending('passkey'); go('/mfa'); return; }
  await continueAuthorization();
}
function bind(form, action) {
  form.addEventListener('submit', async event => {
    event.preventDefault(); clearError(); const button = form.querySelector('button[type=submit]'); button.disabled = true;
    try { await action(); } catch (error) { showError(error.message || 'Please try again.'); } finally { button.disabled = false; }
  });
}
// The provider signs the OAuth query. Its prelogin endpoint verifies that
// signature and the client ID before we display the app or callback host.
const handoffTools = () => import('/assets/redirect-handoff.mjs');
const verifiedRequest = oauthQuery && ['/sign-in', '/mfa', '/consent'].includes(path)
  ? (async () => {
    const { requestCallback } = await handoffTools();
    const callback = requestCallback(oauthQuery, location.origin);
    if (!callback) return null;
    const response = await fetch('/api/auth/oauth2/public-client-prelogin', {
      method: 'POST', credentials: 'same-origin', cache: 'no-store',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ client_id: searchParams.get('client_id'), oauth_query: oauthQuery }),
    });
    if (!response.ok) return null;
    const client = await response.json();
    const name = String(client.client_name || client.name || 'Application').trim().slice(0, 120) || 'Application';
    return { name, callback };
  })().catch(() => null) : Promise.resolve(null);

if (oauthQuery && ['/sign-in', '/mfa', '/consent'].includes(path)) {
  verifiedRequest.then(request => {
    if (!request) {
      $('request-context').hidden = false;
      $('request-context').textContent = 'This application request could not be verified. Return to the application and start sign-in again.';
      return;
    }
    $('request-app').textContent = request.name;
    $('request-host').textContent = request.callback.host;
    $('request-context').hidden = false;
  });
}

function showRequestAccount() {
  session().then(current => {
    if (!current?.user?.email) return;
    $('request-email').textContent = current.user.email;
    $('request-account').hidden = false;
  }).catch(() => {});
}

async function followProviderRedirect(value, accepted = true) {
  const request = await verifiedRequest;
  if (!request) throw new Error('This application request could not be verified. Start sign-in from the application again.');
  const { providerDestination } = await handoffTools();
  const destination = providerDestination(value, request.callback, location.origin);
  if (!destination) throw new Error('The application return address could not be verified. Start sign-in again.');
  if (destination.kind === 'provider') { location.assign(destination.url.href); return; }
  $('heading').textContent = accepted ? 'Returning to your application' : 'Request declined';
  $('intro').textContent = accepted ? 'Your sign-in request is approved.' : 'You declined this sign-in request.';
  for (const element of document.querySelectorAll('.alternate-methods, #login, #verify, #backup-verify, #use-backup-code, #enroll, #setup, #backup-codes, #mfa-restart, #consent, #help')) element.hidden = true;
  $('request-context').hidden = false;
  $('request-app').textContent = request.name;
  $('request-host').textContent = request.callback.host;
  $('handoff-status').textContent = `You will be redirected to ${request.name} automatically. You can also continue now.`;
  $('handoff-link').textContent = `Continue to ${request.name}`;
  $('handoff-link').href = destination.url.href;
  $('handoff').hidden = false;
  showRequestAccount();
  const timer = window.setTimeout(() => location.replace(destination.url.href), 5000);
  $('handoff-pause').hidden = false;
  $('handoff-pause').addEventListener('click', () => {
    window.clearTimeout(timer);
    $('handoff-status').textContent = 'Automatic redirect paused. Continue when you are ready.';
    $('handoff-pause').hidden = true;
    $('handoff-link').focus();
  }, { once: true });
  $('handoff-link').addEventListener('click', () => window.clearTimeout(timer), { once: true });
  $('heading').focus();
}

const loadPasskeyClient = async () => (await import('/assets/passkey-client.mjs')).default;
const browserSupportsPasskeys = () => window.isSecureContext && 'PublicKeyCredential' in window && Boolean(navigator.credentials?.create && navigator.credentials?.get);
if (path === '/sign-in') {
  $('login').hidden = false;
  if (oauthQuery) {
    $('login').hidden = true;
    verifiedRequest.then(request => { $('login').hidden = !request; });
  }

  $('reveal').addEventListener('click', () => {
    const reveal = $('password').type === 'password';
    $('password').type = reveal ? 'text' : 'password';
    $('reveal').textContent = reveal ? 'Hide' : 'Show';
  });
  fetch('/api/auth/managed/capabilities', { credentials: 'same-origin', cache: 'no-store' }).then(async response => {
    if (!response.ok) return;
    const capabilities = await response.json();
    if (oauthQuery && !await verifiedRequest) return;
    $('forgot-link').hidden = capabilities.passwordResetAvailable !== true;
    $('google-sign-in').hidden = !capabilities.providers.includes('google');
    if (!$('google-sign-in').hidden) $('help').textContent = 'New invitation? Continue with Google using the invited email address.';
    $('passkey-sign-in').hidden = !capabilities.passkeys || !browserSupportsPasskeys();
  }).catch(() => {});
  $('google-sign-in').addEventListener('click', async () => {
    clearError(); $('google-sign-in').disabled = true;
    try {
      const callback = new URL('/mfa', location.origin);
      if (query) callback.search = query;
      const result = await call('/api/auth/sign-in/social', {
        provider: 'google', callbackURL: callback.href,
        errorCallbackURL: `${location.origin}/sign-in?google_error=1`,
      });
      if (!result.url) throw new Error('Google sign-in could not be started.');
      markPending('social');
      location.assign(result.url);
    } catch (error) { showError(error.message || 'Google sign-in could not be started.'); $('google-sign-in').disabled = false; }
  });
  $('passkey-sign-in').addEventListener('click', async () => {
    clearError(); $('passkey-sign-in').disabled = true;
    try {
      const authClient = await loadPasskeyClient();
      const result = await authClient.signIn.passkey({ autoFill: false });
      if (result.error || !result.data) throw new Error('Passkey sign-in could not be completed. Try another sign-in method.');
      await finishPasskeySignIn(result.data);
      if (!oauthQuery && !returnToAccount && !returnToAdmin) {
        $('password').value = '';
        document.querySelector('.alternate-methods').hidden = true;
        for (const id of ['login', 'google-sign-in', 'forgot-link', 'help']) $(id).hidden = true;
      }
    } catch (error) { showError(error.message || 'Passkey sign-in could not be completed.'); $('passkey-sign-in').disabled = false; }
  });
  if (new URLSearchParams(location.search).has('google_error')) showError('Google sign-in failed. Use an already linked account or contact your administrator.');
  bind($('login'), async () => {
    const result = await call('/api/auth/sign-in/email', { email: $('email').value.trim(), password: $('password').value, ...(oauthQuery ? { oauth_query: oauthQuery } : {}) });
    $('password').value = '';
    if (result.twoFactorRedirect) { markPending(); go('/mfa'); return; }
    if (result.url && result.redirect) {
      if (oauthQuery) await followProviderRedirect(result.url); else location.assign(result.url);
      return;
    }
    await finishPrimarySignIn();
  });
} else if (path === '/forgot-password') {
  $('heading').textContent = 'Reset your password';
  $('intro').textContent = 'Enter your account email to request a reset link.';
  document.querySelector('.alternate-methods').hidden = true;
  fetch('/api/auth/managed/capabilities', { credentials: 'same-origin', cache: 'no-store' }).then(async response => {
    if (!response.ok) throw new Error();
    const capabilities = await response.json();
    if (capabilities.passwordResetAvailable !== true) throw new Error();
    $('forgot-form').hidden = false;
  }).catch(() => {
    $('reset-status').textContent = 'Password reset is currently unavailable. Contact your administrator for help.';
    $('reset-status').hidden = false;
  });
  $('reset-return').hidden = false;
  bind($('forgot-form'), async () => {
    await call('/api/auth/request-password-reset', { email: $('reset-email').value.trim(), redirectTo: `${location.origin}/reset-password` });
    $('forgot-form').hidden = true;
    $('reset-status').textContent = 'If a password account exists for that email, a reset link will arrive shortly.';
    $('reset-status').hidden = false;
  });
} else if (path === '/reset-password') {
  $('heading').textContent = 'Choose a new password';
  $('intro').textContent = 'Use at least 12 characters. Resetting your password signs out existing sessions.';
  document.querySelector('.alternate-methods').hidden = true;
  $('reset-return').hidden = false;
  const token = searchParams.get('token');
  history.replaceState(null, '', '/reset-password');
  if (!token || searchParams.has('error')) {
    $('reset-status').textContent = 'This reset link is invalid or expired. Request a new link.';
    $('reset-status').hidden = false;
    $('reset-return').innerHTML = '<a href="/forgot-password">Request a new link</a>';
  } else {
    $('reset-form').hidden = false;
    bind($('reset-form'), async () => {
      const password = $('reset-new-password').value;
      if (password !== $('reset-confirm').value) throw new Error('The passwords do not match.');
      await call('/api/auth/reset-password', { token, newPassword: password });
      $('reset-form').reset();
      $('reset-form').hidden = true;
      $('reset-status').textContent = 'Password reset. Sign in again with your new password.';
      $('reset-status').hidden = false;
    });
  }
} else if (path === '/mfa') {
  // Keep the initial screen neutral until server session state is known.
  $('heading').textContent = 'Checking sign-in';
  $('intro').textContent = 'Please wait while we check your sign-in.';
  document.querySelector('.alternate-methods').hidden = true;
  const intent = searchParams.get('intent');
  const protectedIntent = intent === 'step-up' || intent === 'setup' || returnToAdmin || requestedMfa();
  let verificationEndpoint = '/api/auth/two-factor/verify-totp';
  const restartSignIn = () => {
    clearPending();
    location.replace(`/sign-in${oauthQuery ? `?${oauthQuery}` : returnToAdmin ? '?returnTo=%2Fadmin' : ''}`);
  };
  const showVerification = () => {
    document.title = 'Verify your identity | Raymond Gray';
    $('heading').textContent = 'Verify your identity';
    $('intro').textContent = 'Enter the current six-digit code from your authenticator app.';
    $('mfa-restart').hidden = false;
    $('verify').hidden = false;
    $('use-backup-code').hidden = Boolean(currentSession);
  };
  let currentSession = null;
  if (oauthQuery) $('mfa-restart').querySelector('a').href = `/sign-in?${oauthQuery}`;
  session().then(async current => {
    currentSession = current;
    if (oauthQuery && !await verifiedRequest) { restartSignIn(); return; }
    const state = decideMfaScreen(current, pendingChallenge(), protectedIntent, intent === 'setup');
    if (state === 'restart') { restartSignIn(); return; }
    if (state === 'challenge') { showVerification(); return; }
    clearPending();
    verificationEndpoint = '/api/auth/managed/step-up';
    if (state === 'continue') {
      if (returnToAccount && intent === 'step-up' && !oauthQuery) location.assign('/account#methods');
      else await continueAuthorization();
      return;
    }
    if (state === 'enroll') {
      document.title = 'Set up your authenticator | Raymond Gray';
      $('heading').textContent = 'Set up your authenticator';
      $('intro').textContent = intent === 'setup' ? 'Connect an authenticator to enable two-step verification.' : 'This protected action requires two-step verification. You can still use your ordinary account without it.';
      $('enroll').hidden = false;
      const accountsResponse = await fetch('/api/auth/list-accounts', { credentials: 'same-origin', cache: 'no-store' });
      if (!accountsResponse.ok) throw new Error('We could not check your sign-in methods. Please try again.');
      const accounts = await accountsResponse.json();
      const hasPassword = accounts.some(account => account.providerId === 'credential');
      $('enroll-password-wrap').hidden = !hasPassword;
      $('enroll-password').required = hasPassword;
      $('enroll-intro').textContent = hasPassword ? 'Confirm your account password, then connect your authenticator app.' : 'Connect your authenticator app to continue.';
    } else showVerification();
  }).catch(error => showError(error.message));
  async function verifyCode(input, endpoint) {
    const progress = $('verification-progress');
    if (!progress.hidden) return;
    const code = input.value.trim();
    input.value = '';
    const controls = [...document.querySelectorAll('#verify input, #backup-verify input, #use-backup-code, #back-to-authenticator')];
    for (const control of controls) control.disabled = true;
    progress.hidden = false;
    progress.textContent = 'Checking your code…';
    let verified = false;
    try {
      const result = await call(endpoint, { code, ...(oauthQuery && endpoint !== '/api/auth/managed/step-up' ? { oauth_query: oauthQuery } : {}) });
      verified = true; clearPending();
      for (const id of ['verify', 'backup-verify', 'use-backup-code']) $(id).hidden = true;
      progress.textContent = oauthQuery ? 'Code verified. Returning to your application…' : 'Code verified. Finishing sign-in…';
      if (oauthQuery && result.url) await followProviderRedirect(result.url);
      else if (returnToAccount && !oauthQuery) location.assign('/account#methods');
      else await continueAuthorization();
      if (!$('handoff').hidden || (!oauthQuery && !returnToAccount && !returnToAdmin)) progress.hidden = true;
    } catch (error) {
      progress.hidden = true;
      if (!verified) {
        for (const control of controls) control.disabled = false;
        input.focus();
      }
      throw error;
    }
  }
  bind($('verify'), () => verifyCode($('code'), verificationEndpoint));
  $('use-backup-code').addEventListener('click', () => { clearError(); $('intro').textContent = 'Enter a saved recovery code.'; $('verify').hidden = true; $('use-backup-code').hidden = true; $('backup-verify').hidden = false; $('backup-code').focus(); });
  $('back-to-authenticator').addEventListener('click', () => { clearError(); $('intro').textContent = 'Enter the current six-digit code from your authenticator app.'; $('backup-code').value = ''; $('backup-verify').hidden = true; $('verify').hidden = false; $('use-backup-code').hidden = false; $('code').focus(); });
  bind($('backup-verify'), () => verifyCode($('backup-code'), '/api/auth/two-factor/verify-backup-code'));
  bind($('enroll'), async () => {
    const payload = {};
    if (!$('enroll-password-wrap').hidden) payload.password = $('enroll-password').value;
    const data = await call('/api/auth/two-factor/enable', payload);
    $('enroll-password').value = '';
    if (!Array.isArray(data.backupCodes) || data.backupCodes.length < 5) throw new Error('Recovery codes could not be created. Contact your administrator before continuing.');
    pendingBackupCodes = data.backupCodes;
    const key = new URL(data.totpURI).searchParams.get('secret');
    if (!key) throw new Error('Setup could not be started. Please try again.');
    $('setup-key').textContent = key;
    $('totp-qr').hidden = true; $('totp-qr-status').hidden = true;
    try {
      const { createTotpQrDataUrl } = await import('/assets/totp-qr.mjs');
      $('totp-qr').src = await createTotpQrDataUrl(data.totpURI);
      $('totp-qr').hidden = false;
    } catch {
      $('totp-qr-status').hidden = false;
    }
    $('enroll').hidden = true; $('setup').hidden = false;
  });
  bind($('confirm'), async () => {
    const code = $('setup-code').value; $('setup-code').value = '';
    await call('/api/auth/two-factor/verify-totp', { code });
    $('setup-key').textContent = ''; $('totp-qr').removeAttribute('src'); $('totp-qr').hidden = true; $('setup').hidden = true;
    for (const code of pendingBackupCodes) { const item = document.createElement('li'); item.textContent = code; $('backup-code-list').append(item); }
    $('backup-codes').hidden = false;
  });
  $('backup-codes-saved').addEventListener('change', () => { $('finish-enrollment').disabled = !$('backup-codes-saved').checked; });
  $('finish-enrollment').addEventListener('click', async () => {
    if (!$('backup-codes-saved').checked || !pendingBackupCodes.length) return;
    $('finish-enrollment').disabled = true;
    clearError();
    try {
      const current = returnToAccount && !oauthQuery ? null : await session();
      pendingBackupCodes = []; $('backup-code-list').replaceChildren(); $('backup-codes').hidden = true;
      if (returnToAccount && !oauthQuery) { location.assign('/account#methods'); return; }
      if (!freshMfa(current)) {
        currentSession = current;
        verificationEndpoint = '/api/auth/managed/step-up';
        showVerification();
        return;
      }
      await continueAuthorization();
    } catch (error) {
      showError(error.message || 'We could not continue. Please try again.');
    } finally {
      $('finish-enrollment').disabled = !$('backup-codes-saved').checked;
    }
  });
} else if (path === '/consent') {
  $('heading').textContent = 'Allow sign in'; $('intro').textContent = 'Review this request before continuing.'; $('consent').hidden = false;
  const consentRequest = new URLSearchParams(location.search);
  showRequestAccount();
  verifiedRequest.then(request => {
    if (!request) {
      $('consent-description').textContent = 'We cannot verify this application. Return to the application and sign in again.';
      return;
    }
    $('consent-description').textContent = `${request.name} (${request.callback.host}) wants to use your identity to sign you in.`;
    const scopes = (consentRequest.get('scope') || '').split(/\s+/).filter(Boolean);
    let claims = [];
    try {
      const userinfo = JSON.parse(consentRequest.get('claims') || '{}').userinfo;
      if (userinfo && typeof userinfo === 'object' && !Array.isArray(userinfo)) claims = Object.keys(userinfo).slice(0, 32);
    } catch {
      $('consent-description').textContent = 'We cannot verify this request. Return to the application and sign in again.';
      return;
    }
    $('consent-scopes').textContent = `Requested information: ${[...scopes, ...claims].join(', ') || 'identity'}.`;
    $('accept').disabled = false;
  });
  for (const [id, accept] of [['accept', true], ['decline', false]]) $(id).addEventListener('click', async () => {
    clearError(); $('accept').disabled = $('decline').disabled = true;
    try { const result = await call('/api/auth/oauth2/consent', { accept, oauth_query: query }); if (!result.url) throw new Error('Return to the application and try again.'); await followProviderRedirect(result.url, accept); }
    catch (error) { showError(error.message); $('decline').disabled = false; }
  });
} else if (path === '/account') {
  $('heading').textContent = 'Your account';
  $('intro').hidden = true;
  $('account').hidden = false;
  (async () => {
    const current = await session();
    if (!current?.user) {
      $('account-status').textContent = 'Sign in to manage your account.';
      const signIn = document.createElement('a'); signIn.href = '/sign-in'; signIn.textContent = 'Sign in'; $('account-status').append(' ', signIn);
      return;
    }
    $('sign-out').addEventListener('click', async () => { $('sign-out').disabled = true; try { await call('/api/auth/sign-out', {}); location.assign('/sign-in'); } catch (error) { showError(error.message); $('sign-out').disabled = false; } });
    $('setup-link').hidden = true;
    openPortal(current.user.email);
    fetch('/api/auth/managed/admin/eligibility', { credentials: 'same-origin', cache: 'no-store' })
      .then(response => response.ok ? response.json() : { eligible: false })
      .then(({ eligible }) => { document.querySelectorAll('[data-admin-link]').forEach(link => { link.hidden = !eligible; }); })
      .catch(() => { document.querySelectorAll('[data-admin-link]').forEach(link => { link.hidden = true; }); });
    $('account-status').textContent = `Signed in as ${current.user.email}.`;
    $('methods-summary').textContent = 'Manage your sign-in methods';
    $('factor-summary').textContent = current.user.twoFactorEnabled ? 'Authenticator enabled' : 'Authenticator optional';
    $('setup-link').hidden = Boolean(current.user.twoFactorEnabled);
    let accountDetailsStarted = false;
    const loadAccountDetails = async () => {
      if (!['#methods', '#verification'].includes(location.hash) || accountDetailsStarted) return;
      accountDetailsStarted = true;
      try {
        const [accountsResponse, capabilitiesResponse] = await Promise.all([
          fetch('/api/auth/list-accounts', { credentials: 'same-origin', cache: 'no-store' }),
          fetch('/api/auth/managed/capabilities', { credentials: 'same-origin', cache: 'no-store' }),
        ]);
        if (!accountsResponse.ok || !capabilitiesResponse.ok) throw new Error('We could not load your linked accounts. Please try again.');
        const accounts = await accountsResponse.json();
        const capabilities = await capabilitiesResponse.json();
        const hasPassword = accounts.some(account => account.providerId === 'credential');
        $('account-status').textContent = `Signed in as ${current.user.email}.`;
        $('methods-summary').textContent = accounts.map(item => item.providerId === 'credential' ? 'Password' :
          item.providerId === 'google' ? 'Google' : item.providerId).join(' · ') || 'Manage your connected accounts';
        $('factor-summary').textContent = current.user.twoFactorEnabled ? 'Authenticator enabled' : 'Authenticator optional';
        $('factor-description').textContent = current.user.twoFactorEnabled
          ? 'Your authenticator is connected. Keep your recovery codes somewhere safe.'
          : 'Connect an authenticator to protect your account and manage sign-in methods.';
        const verifiedAt = Date.parse(current.session?.twoFactorVerifiedAt || '');
        const mfaFresh = current.user.twoFactorEnabled === true && current.session?.twoFactorVerified === true && Number.isFinite(verifiedAt) && verifiedAt <= Date.now() + 30_000 && verifiedAt > Date.now() - 10 * 60_000;
        $('setup-link').hidden = Boolean(current.user.twoFactorEnabled);
        $('recovery-verify').hidden = !current.user.twoFactorEnabled || mfaFresh;
        $('recovery-regenerate').hidden = !current.user.twoFactorEnabled || !mfaFresh;
        $('recovery-password-wrap').hidden = !hasPassword;
        $('recovery-password').required = hasPassword;
        bind($('recovery-regenerate'), async () => {
          if (!confirm('Replace all existing recovery codes?')) return;
          const password = $('recovery-password').value;
          $('recovery-password').value = '';
          const result = await call('/api/auth/two-factor/generate-backup-codes', hasPassword ? { password } : {});
          if (!Array.isArray(result.backupCodes) || !result.backupCodes.length) throw new Error('Recovery codes could not be displayed. Verify your identity before trying again.');
          $('recovery-code-list').replaceChildren(...result.backupCodes.map(code => {
            const item = document.createElement('li'); item.textContent = code; return item;
          }));
          $('recovery-regenerate').hidden = true;
          $('recovery-result').hidden = false;
          $('recovery-done').focus();
        });
        const clearRecovery = () => {
          $('recovery-code-list').replaceChildren();
          $('recovery-result').hidden = true;
        };
        $('recovery-done').addEventListener('click', clearRecovery);
        window.addEventListener('pagehide', clearRecovery, { once: true });
        window.addEventListener('hashchange', clearRecovery);
        $('help').hidden = true;

        if (!mfaFresh) $('verify-mfa').hidden = false;
        $('password-sign-in').hidden = false;
        if (hasPassword) $('password-status').textContent = 'Email and password sign-in is enabled for this account.';
        else if (!mfaFresh) $('password-status').textContent = 'Verify your identity again before adding email and password sign-in. Security verification is valid for 10 minutes.';
        else {
          $('password-status').textContent = 'Choose a password you will use with this email address. Your password is sent only to Raymond Gray Auth.';
          $('password-form').hidden = false;
          bind($('password-form'), async () => {
            const password = $('new-password').value;
            if (password.length < 12 || password.length > 128) throw new Error('Use a password between 12 and 128 characters.');
            if (password !== $('confirm-password').value) throw new Error('The passwords do not match.');
            let response;
            try {
              response = await fetch('/api/auth/managed/account/set-password', { method: 'POST', credentials: 'same-origin', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ newPassword: password }) });
            } catch { throw new Error('The password could not be set. Please try again.'); }
            const result = await response.json().catch(() => ({}));
            if (!response.ok) throw new Error(result.error || 'The password could not be set. Please try again.');
            $('new-password').value = '';
            $('confirm-password').value = '';
            $('password-form').hidden = true;
            $('password-status').textContent = 'Email and password sign-in is now enabled for this account.';
          });
        }
        let passkeysStarted = false;
        const loadPasskeysForPage = async () => {
          if (location.hash !== '#methods' || passkeysStarted) return;
          passkeysStarted = true;
          if (capabilities.passkeys) {
            $('passkeys').hidden = false;
            const recentLogin = Number.isFinite(Date.parse(current.session?.createdAt || '')) && Date.parse(current.session.createdAt) <= Date.now() + 30_000 && Date.parse(current.session.createdAt) >= Date.now() - 15 * 60_000;
            if (!current.user.twoFactorEnabled && !recentLogin) $('passkey-status').textContent = 'Sign in again to add or manage passkeys. Security verification is valid for 15 minutes.';
            else if (current.user.twoFactorEnabled && !mfaFresh) $('passkey-status').textContent = 'Verify your identity again to view or change passkeys. Security verification is valid for 10 minutes.';
            else if (!browserSupportsPasskeys()) $('passkey-status').textContent = 'This browser does not support passkeys. Use a supported browser to manage them.';
            else {
              try {
                const authClient = await loadPasskeyClient();
                const result = await authClient.passkey.listUserPasskeys();
                if (result.error || !Array.isArray(result.data)) throw new Error('Passkeys could not be loaded.');
                $('passkey-status').textContent = result.data.length ? 'Passkeys saved to your account:' : 'No passkeys are registered yet.';
                for (const passkey of result.data) {
                  const row = document.createElement('div'); row.className = 'account-row';
                  const label = document.createElement('span'); label.textContent = passkey.name || 'Passkey'; row.append(label);
                  const remove = document.createElement('button'); remove.type = 'button'; remove.className = 'secondary'; remove.textContent = 'Remove';
                  remove.addEventListener('click', async () => {
                    if (!window.confirm(`Remove ${passkey.name || 'this passkey'} from your account?`)) return;
                    remove.disabled = true;
                    try {
                      const deleted = await authClient.passkey.deletePasskey({ id: passkey.id });
                      if (deleted.error) throw new Error('Passkey could not be removed.');
                      location.reload();
                    } catch (error) { showError(error.message || 'Passkey could not be removed.'); remove.disabled = false; }
                  });
                  row.append(remove); $('passkey-list').append(row);
                }
                $('passkey-add-form').hidden = false;
                bind($('passkey-add-form'), async () => {
                  const name = $('passkey-name').value.trim();
                  if (!name) throw new Error('Enter a name for this passkey.');
                  const added = await authClient.passkey.addPasskey({ name });
                  if (added.error) throw new Error('Passkey registration could not be completed. Try again or use another sign-in method.');
                  $('passkey-name').value = ''; location.reload();
                });
              } catch (error) { $('passkey-status').textContent = 'Passkeys could not be loaded. Please try again.'; showError(error.message || 'Passkeys could not be loaded.'); }
            }
          }
        };
        window.addEventListener('hashchange', loadPasskeysForPage);
        await loadPasskeysForPage();
        for (const account of accounts) {
          const row = document.createElement('div'); row.className = 'account-row';
          const label = document.createElement('span'); label.textContent = account.providerId === 'credential' ? 'Password sign-in' : `${account.providerId} account`;
          row.append(label);
          if (account.providerId !== 'credential' && mfaFresh) {
            const unlink = document.createElement('button'); unlink.type = 'button'; unlink.className = 'secondary'; unlink.textContent = 'Unlink'; unlink.addEventListener('click', async () => {
              if (!window.confirm(`Unlink this ${account.providerId} sign-in method?`)) return;
              unlink.disabled = true;
              try { await call('/api/auth/unlink-account', { accountId: account.id }); location.reload(); }
              catch (error) { showError(error.message); unlink.disabled = false; $('verify-mfa').hidden = false; }
            }); row.append(unlink);
          }
          $('account-list').append(row);
        }
        const googleLinked = accounts.some(account => account.providerId === 'google');
        if (capabilities.providers.includes('google') && !googleLinked && mfaFresh) $('link-google').hidden = false;
        else if (!capabilities.providers.includes('google')) $('provider-status').textContent = 'Google linking is unavailable until the OAuth client is configured.';
        $('link-google').addEventListener('click', async () => {
          $('link-google').disabled = true;
          try {
            const result = await call('/api/auth/link-social', { provider: 'google', callbackURL: `${location.origin}/account?linked=1`, errorCallbackURL: `${location.origin}/account?link_error=1` });
            if (result.url) location.assign(result.url); else throw new Error('The provider did not start the linking flow.');
          } catch (error) { showError(error.message); $('link-google').disabled = false; }
        });

        if (new URLSearchParams(location.search).has('link_error')) showError('The provider could not link that account. No automatic account merge was performed.');
      } catch (error) {
        accountDetailsStarted = false;
        showError(error.message || 'Your account details could not be loaded.');
      }
    };
    window.addEventListener('hashchange', loadAccountDetails);
    await loadAccountDetails();
  })().catch(error => { $('account-status').textContent = 'Your account could not be loaded.'; showError(error.message); });
} else { $('heading').textContent = 'Page not found'; $('intro').textContent = 'Return to the application and try again.'; }
