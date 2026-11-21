const $ = id => document.getElementById(id);
const status = (message, error = false) => { $('status').textContent = message; $('status').toggleAttribute('data-error', error); };
async function api(path, options = {}) {
  const response = await fetch(`/api/auth/managed/admin${path}`, { credentials: 'same-origin', cache: 'no-store', ...options, headers: { ...(options.body ? { 'content-type': 'application/json' } : {}), ...(options.headers || {}) } });
  const body = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(body.error || `Request failed (${response.status})`);
  return body;
}
const post = (path, data) => api(path, { method: 'POST', headers: { 'x-requested-with': 'fetch' }, body: JSON.stringify(data) });
let realms = [], users = [];
function esc(value) { const node = document.createElement('span'); node.textContent = value ?? ''; return node.innerHTML; }
async function refresh() {
  const result = await api('/realms'); realms = result.realms;
  $('realms').innerHTML = realms.length ? `<ul>${realms.map(r => `<li><strong>${esc(r.name)}</strong> (${esc(r.slug)}) · ${r.memberCount} members · ${r.clientCount} apps · <button type="button" data-realm-status="${esc(r.id)}" data-status="${r.status === 'active' ? 'suspended' : 'active'}">${r.status === 'active' ? 'Suspend' : 'Reactivate'}</button></li>`).join('')}</ul>` : '<p>No realms yet.</p>';
  $('client-realm').innerHTML = realms.map(r => `<option value="${esc(r.id)}">${esc(r.name)}</option>`).join('');
  $('new-client-realm').innerHTML = $('client-realm').innerHTML;
  $('invite-realms').innerHTML = realms.map(r => `<label><input type="checkbox" value="${esc(r.id)}"> ${esc(r.name)}</label>`).join('') || '<p>Create a realm before inviting a user.</p>';
  await loadUsers();
  await loadInvitations();
  await loadClients();
}
async function loadInvitations() {
  const { invitations } = await api('/invitations');
  $('invitations').innerHTML = invitations.length ? `<h3>Recent invitations</h3><ul>${invitations.map(i => `<li>${esc(i.email)} · ${esc(i.status)} · ${i.realms.map(r => esc(r.name)).join(', ')}${i.status === 'pending' ? ` <button type="button" data-send-invite="${esc(i.id)}">Send invite email</button> <button type="button" data-revoke-invite="${esc(i.id)}">Revoke</button>` : ''}</li>`).join('')}</ul>` : '<p>No invitations yet.</p>';
}
async function loadClients() {
  const { clients } = await api('/clients');
  $('clients').innerHTML = `<h3>Registered applications</h3>${clients.length ? `<ul>${clients.map(c => `<li><strong>${esc(c.name || c.clientId)}</strong> · ${esc(c.realmName)} · ${esc(c.applicationType || 'OIDC')} · ${c.disabled ? 'disabled' : 'active'}<br><code>${esc(c.clientId)}</code><br>Callbacks: ${(c.redirectUris || []).map(uri => `<code>${esc(uri)}</code>`).join(', ')}${c.backchannelLogoutUri ? `<br>Back-channel logout: <code>${esc(c.backchannelLogoutUri)}</code>` : ''} <button type="button" data-client-status="${esc(c.clientId)}" data-disabled="${c.disabled ? 'false' : 'true'}">${c.disabled ? 'Enable' : 'Disable'}</button></li>`).join('')}</ul>` : '<p>No applications connected.</p>'}`;
}
async function loadUsers() {
  const data = await api(`/users?q=${encodeURIComponent($('user-search').value)}`); users = data.users;
  $('users').innerHTML = users.length ? `<ul>${users.map(u => `<li><strong>${esc(u.name)}</strong> · ${esc(u.email)}${u.emailVerified ? '' : ' · unverified'}${realms.length ? `<div>${realms.map(r => { const m = u.memberships.find(x => x.realmId === r.id); if (m?.status === 'active') return `<button type="button" data-user="${esc(u.id)}" data-realm="${esc(r.id)}" data-action="revoke">Remove ${esc(r.name)}</button>`; if (m?.status === 'suspended') return `<button type="button" data-user="${esc(u.id)}" data-realm="${esc(r.id)}" data-action="grant">Restore ${esc(r.name)}</button><button type="button" data-user="${esc(u.id)}" data-realm="${esc(r.id)}" data-action="revoke">Retry sign-out</button>`; return `<button type="button" data-user="${esc(u.id)}" data-realm="${esc(r.id)}" data-action="grant">Grant ${esc(r.name)}</button>`; }).join(' ')}</div>` : ''}</li>`).join('')}</ul>` : '<p>No accounts match.</p>';
}
async function init() {
  try {
    const session = await fetch('/api/auth/get-session', { credentials: 'same-origin', cache: 'no-store' });
    const current = await session.json();
    if (!current?.user) { location.replace('/sign-in?returnTo=%2Fadmin'); return; }
    const verifiedAt = current.session?.twoFactorVerifiedAt && new Date(current.session.twoFactorVerifiedAt).getTime();
    const mfaFresh = current.user.twoFactorEnabled === true && current.session?.twoFactorVerified === true
      && Number.isFinite(verifiedAt) && verifiedAt <= Date.now() + 30_000 && verifiedAt > Date.now() - 2 * 60 * 60_000;
    if (!mfaFresh) { location.replace('/mfa?returnTo=%2Fadmin'); return; }
    await api('/overview');
    $('console').hidden = false; status(`Signed in as ${current.user.email}.`); await refresh();
  } catch (error) {
    status(error.message === 'administrator MFA required'
      ? 'This account is not authorized for identity administration. Sign in with the approved owner account.'
      : error.message, true);
  }
}
$('realm-form').addEventListener('submit', async event => { event.preventDefault(); try { const name = $('realm-name').value.trim(); await post('/realms', { name, slug: $('realm-slug').value.trim() }); event.target.reset(); status('Realm created.'); await refresh(); } catch (error) { status(error.message, true); } });
$('users').addEventListener('click', async event => { const button = event.target.closest('button[data-user]'); if (!button) return; if (button.dataset.action === 'revoke' && !confirm('Remove this user from the realm, revoke its identity-provider tokens, and sign them out of connected apps? They may need to sign in again to other realms.')) return; try { await post('/memberships', { userId: button.dataset.user, realmId: button.dataset.realm, action: button.dataset.action }); status('Realm access updated and connected sessions revoked.'); await loadUsers(); } catch (error) { status(error.message, true); } });
$('client-form').addEventListener('submit', async event => { event.preventDefault(); try { await post('/clients/link', { realmId: $('client-realm').value, clientId: $('client-id').value.trim() }); event.target.reset(); status('OIDC client connected.'); await refresh(); } catch (error) { status(error.message, true); } });
$('new-client-form').addEventListener('submit', async event => {
  event.preventDefault();
  const output = $('new-client-result'); output.textContent = '';
  try {
    const uris = field => [...new Set($(field).value.split(/\r?\n/).map(value => value.trim()).filter(Boolean))];
    const validateUris = values => {
      if (!values.length) throw new Error('Enter at least one exact redirect URI.');
      for (const value of values) {
        const uri = new URL(value);
        const local = uri.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(uri.hostname);
        if (uri.protocol !== 'https:' && !local) throw new Error('Use HTTPS URLs, except for loopback development callbacks.');
        if (uri.username || uri.password || uri.hash) throw new Error('Callback URLs cannot contain credentials or fragments.');
      }
      return values;
    };
    const redirects = validateUris(uris('new-client-redirects'));
    const logout = $('new-client-logout').value.trim() ? validateUris(uris('new-client-logout')) : [];
    const backchannel = $('new-client-backchannel').value.trim();
    if (backchannel) {
      const uri = new URL(backchannel);
      if (uri.protocol !== 'https:' || uri.username || uri.password || uri.hash || backchannel.includes('*')) throw new Error('Back-channel logout URI must be an exact HTTPS URL.');
    }
    const payload = {
      client_name: $('new-client-name').value.trim(),
      redirect_uris: redirects,
      ...(logout.length ? { post_logout_redirect_uris: logout } : {}),
      ...(backchannel ? { backchannel_logout_uri: backchannel, backchannel_logout_session_required: true } : {}),
      application_type: 'web',
      token_endpoint_auth_method: 'client_secret_basic',
      grant_types: ['authorization_code'], response_types: ['code'],
      scope: 'openid profile email', require_pkce: true, enable_end_session: true, skip_consent: false,
    };
    const response = await fetch('/api/auth/admin/oauth2/create-client', { method: 'POST', credentials: 'same-origin', cache: 'no-store', headers: { 'content-type': 'application/json' }, body: JSON.stringify(payload) });
    const client = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(client.message || client.error || `Client registration failed (${response.status}).`);
    const secret = client.client_secret || '';
    try { await post('/clients/link', { realmId: $('new-client-realm').value, clientId: client.client_id }); }
    catch (error) {
      output.innerHTML = `<h3>Client created but not assigned</h3><p>It cannot authorize sign-ins until connected to a realm.</p><p>Client ID: <code>${esc(client.client_id)}</code></p>${secret ? `<p>Client secret (shown once): <code>${esc(secret)}</code></p><p>Copy it to the app server's encrypted environment now.</p>` : '<p>This public client has no secret.</p>'}`;
      throw new Error(`Client is unassigned and cannot authorize sign-ins. Connect client ID ${client.client_id} to a realm. ${error.message}`);
    }
    output.innerHTML = `<h3>Client registered and assigned</h3><p>Client ID: <code>${esc(client.client_id)}</code></p>${secret ? `<p>Client secret (shown once): <code>${esc(secret)}</code></p><p>Copy this secret directly to the app server's encrypted environment. It will not be saved here.</p>` : '<p>This public client has no secret. Keep PKCE enabled.</p>'}`;
    event.target.reset(); status('OIDC client registered and assigned.'); await refresh();
  } catch (error) { status(error.message, true); }
});
$('invite-form').addEventListener('submit', async event => { event.preventDefault(); try { const realmIds = [...$('invite-realms').querySelectorAll('input:checked')].map(input => input.value); const invitation = await post('/invitations', { name: $('invite-name').value.trim(), email: $('invite-email').value.trim(), realmIds }); $('invitation-result').innerHTML = `<p>Invitation created for <strong>${esc(invitation.email)}</strong>. Expires in seven days. Ask them to sign in with this exact Google email: <a href="${esc(invitation.signInUrl)}">${esc(invitation.signInUrl)}</a></p>`; event.target.reset(); status(invitation.emailSent ? 'Invitation created and email sent.' : 'Invitation created; email delivery failed.', !invitation.emailSent); await loadInvitations(); } catch (error) { status(error.message, true); } });
  $('invitations').addEventListener('click', async event => { const sendButton = event.target.closest('[data-send-invite]'); if (sendButton) { try { const result = await post('/invitations/send', { id: sendButton.dataset.sendInvite }); status(result.emailSent ? 'Invitation email sent.' : 'Invitation remains active, but email delivery failed.', !result.emailSent); } catch (error) { status(error.message, true); } return; } const button = event.target.closest('[data-revoke-invite]'); if (!button) return; try { await post('/invitations/revoke', { id: button.dataset.revokeInvite }); status('Invitation revoked.'); await loadInvitations(); } catch (error) { status(error.message, true); } });
$('realms').addEventListener('click', async event => { const button = event.target.closest('[data-realm-status]'); if (!button) return; if (button.dataset.status === 'suspended' && !confirm('Suspend this realm and revoke identity-provider tokens for all its apps?')) return; try { await post('/realms/status', { realmId: button.dataset.realmStatus, status: button.dataset.status }); status(`Realm ${button.dataset.status}.`); await refresh(); } catch (error) { status(error.message, true); } });
$('clients').addEventListener('click', async event => { const button = event.target.closest('[data-client-status]'); if (!button) return; const disabling = button.dataset.disabled === 'true'; if (disabling && !confirm('Disable this client and revoke its identity-provider tokens?')) return; try { await post('/clients/status', { clientId: button.dataset.clientStatus, disabled: disabling }); status(`OIDC client ${disabling ? 'disabled' : 'enabled'}.`); await loadClients(); } catch (error) { status(error.message, true); } });
$('user-search').addEventListener('input', () => { clearTimeout(window.searchTimer); window.searchTimer = setTimeout(() => loadUsers().catch(e => status(e.message, true)), 250); });
$('signout').addEventListener('click', async () => { await fetch('/api/auth/sign-out', { method: 'POST', headers: { 'content-type': 'application/json' }, credentials: 'same-origin', body: '{}' }); location.assign('/sign-in'); });
init();
