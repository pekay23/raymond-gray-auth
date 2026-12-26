console.log('ADMIN JS LOADED');
const $ = id => document.getElementById(id);
const status = (message, error = false) => {
  $('status').textContent = message;
  $('status').toggleAttribute('data-error', error);
};

// CSRF token handling
let csrfToken = null;

async function fetchCsrfToken() {
  try {
    const response = await fetch('/api/auth/managed/capabilities', { credentials: 'same-origin', cache: 'no-store' });
    const data = await response.json();
    if (data.csrfToken) {
      csrfToken = data.csrfToken;
    }
  } catch (e) {
    // Ignore errors, CSRF is optional for now
  }
}

// Toast notification system
let toastContainer = null;

function ensureToastContainer() {
  if (!toastContainer) {
    toastContainer = document.createElement('div');
    toastContainer.className = 'toast-container';
    toastContainer.setAttribute('role', 'region');
    toastContainer.setAttribute('aria-label', 'Notifications');
    toastContainer.setAttribute('aria-live', 'polite');
    document.body.appendChild(toastContainer);
  }
  return toastContainer;
}

function showToast({ type = 'info', title, message, duration = 5000 }) {
  const container = ensureToastContainer();
  const toast = document.createElement('div');
  toast.className = `toast toast-${type}`;
  toast.setAttribute('role', 'alert');
  toast.setAttribute('aria-live', type === 'error' ? 'assertive' : 'polite');

  const icons = {
    success: '<svg class="toast-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M22 11.08V12a10 10 0 1 1-5.93-9.14"/><polyline points="22 4 12 14.01 9 11.01"/></svg>',
    error: '<svg class="toast-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="12" cy="12" r="10"/><line x1="15" y1="9" x2="9" y2="15"/><line x1="9" y1="9" x2="15" y2="15"/></svg>',
    warning: '<svg class="toast-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M10.29 3.86L1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0z"/><line x1="12" y1="9" x2="12" y2="13"/><line x1="12" y1="17" x2="12.01" y2="17"/></svg>',
    info: '<svg class="toast-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="12" cy="12" r="10"/><line x1="12" y1="16" x2="12" y2="12"/><line x1="12" y1="8" x2="12.01" y2="8"/></svg>'
  };

  const titleId = `toast-title-${Date.now()}`;
  const messageId = `toast-message-${Date.now()}`;

  toast.innerHTML = `
    <span class="toast-icon" aria-hidden="true">${icons[type] || icons.info}</span>
    <div class="toast-content">
      ${title ? `<div class="toast-title" id="${titleId}">${esc(title)}</div>` : ''}
      ${message ? `<div class="toast-message" id="${messageId}">${esc(message)}</div>` : ''}
    </div>
    <button type="button" class="toast-close" aria-label="Dismiss">
      <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg>
    </button>
  `;

  if (title) toast.setAttribute('aria-labelledby', titleId);
  if (message) toast.setAttribute('aria-describedby', messageId);

  const closeBtn = toast.querySelector('.toast-close');
  const removeToast = () => {
    toast.classList.add('removing');
    toast.addEventListener('animationend', () => toast.remove(), { once: true });
  };
  closeBtn.addEventListener('click', removeToast);

  container.appendChild(toast);

  if (duration > 0) {
    setTimeout(removeToast, duration);
  }

  return toast;
}

function toastSuccess(title, message, duration) { return showToast({ type: 'success', title, message, duration }); }
function toastError(title, message, duration) { return showToast({ type: 'error', title, message, duration }); }
function toastWarning(title, message, duration) { return showToast({ type: 'warning', title, message, duration }); }
function toastInfo(title, message, duration) { return showToast({ type: 'info', title, message, duration }); }

async function api(path, options = {}) {
  const makeRequest = async (csrf) => {
    const headers = {
      ...(options.body ? { 'content-type': 'application/json' } : {}),
      ...(options.headers || {})
    };
    if (csrf && options.method !== 'GET') {
      headers['x-csrf-token'] = csrf;
    }
    const response = await fetch(`/api/auth/managed/admin${path}`, {
      credentials: 'same-origin',
      cache: 'no-store',
      ...options,
      headers
    });
    const body = await response.json().catch(() => ({}));
    return { response, body };
  };

  let { response, body } = await makeRequest(csrfToken);

  // Handle CSRF token refresh on 403 (token may have expired)
  if (response.status === 403 && !body.error?.includes('administrator MFA')) {
    await fetchCsrfToken();
    if (csrfToken) {
      ({ response, body } = await makeRequest(csrfToken));
    }
  }

  if (!response.ok) throw new Error(body.error || `Request failed (${response.status})`);
  return body;
}

const post = (path, data) => api(path, { method: 'POST', headers: { 'x-requested-with': 'fetch' }, body: JSON.stringify(data) });

let realms = [];
let users = [];
let sessionInvitations = [];

function esc(value) {
  const node = document.createElement('span');
  node.textContent = value ?? '';
  return node.innerHTML;
}

function formatDate(dateString) {
  const date = new Date(dateString);
  return date.toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });
}

function getStatusBadge(status) {
  const badges = {
    active: '<span class="badge badge-active">Active</span>',
    suspended: '<span class="badge badge-suspended">Suspended</span>',
    pending: '<span class="badge badge-pending">Pending</span>',
    accepted: '<span class="badge badge-accepted">Accepted</span>',
    expired: '<span class="badge badge-expired">Expired</span>',
    revoked: '<span class="badge badge-revoked">Revoked</span>',
    disabled: '<span class="badge badge-disabled">Disabled</span>',
    enabled: '<span class="badge badge-enabled">Enabled</span>'
  };
  return badges[status] || `<span class="badge">${esc(status)}</span>`;
}

function createTable(headers, rows, emptyMessage = 'No data.') {
  if (!rows.length) return `<p class="empty-state">${esc(emptyMessage)}</p>`;
  const thead = `<thead><tr>${headers.map(h => `<th scope="col">${h}</th>`).join('')}</tr></thead>`;
  const tbody = `<tbody>${rows.map(r => `<tr>${r.map(c => `<td>${c}</td>`).join('')}</tr>`).join('')}</tbody>`;
  return `<table class="data-table">${thead}${tbody}</table>`;
}

function setButtonLoading(button, loading) {
  if (!button) return;
  if (loading) {
    button.dataset.originalText = button.textContent;
    button.disabled = true;
    button.textContent = 'Working...';
  } else {
    button.disabled = false;
    button.textContent = button.dataset.originalText || button.textContent;
  }
}

async function refresh() {
  const result = await api('/realms');
  realms = result.realms;

  renderRealms();
  await renderAccounts();
  await renderInvitations();
  await renderClients();
  updateRealmSelects();
  updateInviteRealms();
}

function updateRealmSelects() {
  const options = realms.map(r => `<option value="${esc(r.id)}">${esc(r.name)}</option>`).join('');
  $('client-realm').innerHTML = `<option value="">Select a realm...</option>${  options}`;
  $('new-client-realm').innerHTML = `<option value="">Select a realm...</option>${  options}`;
}

function updateInviteRealms() {
  const container = $('invite-realms');
  if (!realms.length) {
    container.innerHTML = '<p class="empty-state">Create a realm before inviting a user.</p>';
    return;
  }
  container.innerHTML = realms.map(r =>
    `<label class="checkbox-item"><input type="checkbox" value="${esc(r.id)}"> ${esc(r.name)}</label>`
  ).join('');
}

function renderRealms() {
  const rows = realms.map(r => [
    esc(r.name),
    esc(r.slug),
    getStatusBadge(r.status),
    `<span class="tabular-nums">${r.memberCount}</span>`,
    `<span class="tabular-nums">${r.clientCount}</span>`,
    `<button type="button" class="action-btn" data-realm-status="${esc(r.id)}" data-status="${r.status === 'active' ? 'suspended' : 'active'}" aria-label="${r.status === 'active' ? 'Suspend' : 'Reactivate'} ${esc(r.name)}">${r.status === 'active' ? 'Suspend' : 'Reactivate'}</button>`
  ]);
  $('realms').innerHTML = createTable(
    ['Name', 'Slug', 'Status', 'Members', 'Apps', 'Action'],
    rows,
    'No realms yet. Create your first realm above.'
  );
}

async function renderAccounts() {
  try {
    const data = await api(`/users?q=${encodeURIComponent($('user-search').value)}`);
    users = data.users;

    const rows = users.map(u => {
      const membershipCells = realms.map(r => {
        const m = u.memberships.find(x => x.realmId === r.id);
        if (m?.status === 'active') {
          return `<button type="button" class="action-btn action-btn-danger" data-user="${esc(u.id)}" data-realm="${esc(r.id)}" data-action="revoke" aria-label="Remove ${esc(u.name)} from ${esc(r.name)}">Remove</button>`;
        }
        if (m?.status === 'suspended') {
          return `<div class="btn-group"><button type="button" class="action-btn" data-user="${esc(u.id)}" data-realm="${esc(r.id)}" data-action="grant" aria-label="Restore ${esc(u.name)} to ${esc(r.name)}">Restore</button><button type="button" class="action-btn action-btn-danger" data-user="${esc(u.id)}" data-realm="${esc(r.id)}" data-action="revoke" aria-label="Retry sign-out for ${esc(u.name)} in ${esc(r.name)}">Retry sign-out</button></div>`;
        }
        return `<button type="button" class="action-btn" data-user="${esc(u.id)}" data-realm="${esc(r.id)}" data-action="grant" aria-label="Grant ${esc(u.name)} access to ${esc(r.name)}">Grant</button>`;
      }).join(' ');

      return [
        esc(u.name),
        esc(u.email),
        u.emailVerified ? '<span class="badge badge-verified">Verified</span>' : '<span class="badge badge-unverified">Unverified</span>',
        realms.length ? membershipCells : '<span class="muted">No realms</span>',
        `<button type="button" class="action-btn" data-user="${esc(u.id)}" data-action="subject" aria-label="Copy OIDC subject for ${esc(u.name)}">Copy subject</button>`
      ];
    });

    const headers = ['Name', 'Email', 'Status', realms.length ? 'Realm actions' : '', 'OIDC subject'];
    $('users').innerHTML = createTable(headers, rows, 'No accounts match.');
  } catch (error) {
    $('users').innerHTML = `<p class="empty-state" style="color: #b54634;">Failed to load accounts: ${esc(error.message)}</p>`;
    throw error;
  }
}

async function renderInvitations() {
  try {
    const { invitations } = await api('/invitations');
    const rows = invitations.map(i => [
      esc(i.email),
      esc(i.name),
      getStatusBadge(i.status),
      i.realms.map(r => esc(r.name)).join(', ') || '--',
      formatDate(i.createdAt),
      i.status === 'pending' ?
        `<div class="btn-group"><button type="button" class="action-btn" data-send-invite="${esc(i.id)}" aria-label="Resend invitation email to ${esc(i.email)}">Resend</button><button type="button" class="action-btn action-btn-danger" data-revoke-invite="${esc(i.id)}" aria-label="Revoke invitation for ${esc(i.email)}">Revoke</button></div>` :
        '--'
    ]);
    $('invitations').innerHTML = createTable(
      ['Email', 'Name', 'Status', 'Realms', 'Created', 'Actions'],
      rows,
      'No invitations yet.'
    );
  } catch (error) {
    $('invitations').innerHTML = `<p class="empty-state" style="color: #b54634;">Failed to load invitations: ${esc(error.message)}</p>`;
    throw error;
  }
}

function renderSessionInvitations() {
  if (!sessionInvitations.length) {
    $('session-invitations').innerHTML = '<p class="empty-state">No invitations created in this session.</p>';
    return;
  }
  const rows = sessionInvitations.map(inv => [
    esc(inv.email),
    esc(inv.name),
    inv.realmIds.map(id => {
      const realm = realms.find(r => r.id === id);
      return realm ? esc(realm.name) : id;
    }).join(', ') || '--',
    `<button type="button" class="action-btn action-btn-danger" data-remove-session-invite="${esc(inv.id)}" aria-label="Remove ${esc(inv.email)} from pending invites">Remove</button>`
  ]);
  $('session-invitations').innerHTML = createTable(
    ['Email', 'Name', 'Realms', 'Action'],
    rows
  );
}

async function renderClients() {
  try {
    const { clients } = await api('/clients');
    const rows = clients.map(c => [
      esc(c.name || c.clientId),
      esc(c.realmName),
      esc(c.applicationType || 'OIDC'),
      c.disabled ? getStatusBadge('disabled') : getStatusBadge('enabled'),
      `<code>${esc(c.clientId)}</code>`,
      (c.redirectUris || []).map(uri => `<code>${esc(uri)}</code>`).join('<br>'),
      c.backchannelLogoutUri ? `<code>${esc(c.backchannelLogoutUri)}</code>` : '--',
      `<button type="button" class="action-btn ${c.disabled ? '' : 'action-btn-danger'}" data-client-status="${esc(c.clientId)}" data-disabled="${c.disabled ? 'false' : 'true'}" aria-label="${c.disabled ? 'Enable' : 'Disable'} ${esc(c.name || c.clientId)}">${c.disabled ? 'Enable' : 'Disable'}</button>`
    ]);
    $('clients').innerHTML = createTable(
      ['Name', 'Realm', 'Type', 'Status', 'Client ID', 'Redirect URIs', 'Back-channel Logout', 'Action'],
      rows,
      'No applications connected.'
    );
  } catch (error) {
    $('clients').innerHTML = `<p class="empty-state" style="color: #b54634;">Failed to load clients: ${esc(error.message)}</p>`;
    throw error;
  }
}

function switchTab(tabId) {
  const tabs = document.querySelectorAll('[role="tab"]');
  const panels = document.querySelectorAll('[role="tabpanel"]');

  tabs.forEach(tab => {
    const isActive = tab.id === `tab-${tabId}`;
    tab.setAttribute('aria-selected', isActive);
    tab.setAttribute('tabindex', isActive ? '0' : '-1');
  });

  let targetPanel = null;
  panels.forEach(panel => {
    const isActive = panel.id === `panel-${tabId}`;
    panel.hidden = !isActive;
    if (isActive) targetPanel = panel;
  });

  if (targetPanel) {
    const heading = targetPanel.querySelector('h2');
    if (heading) heading.focus({ preventScroll: true });
  }

  if (tabId === 'accounts') {
    renderAccounts().catch(e => status(e.message, true));
  }
  if (tabId === 'invitations') {
    renderInvitations().catch(e => status(e.message, true));
  }
  if (tabId === 'clients') {
    renderClients().catch(e => status(e.message, true));
  }
}

function setupTabs() {
  const tabs = document.querySelectorAll('[role="tab"]');
  const tabArray = Array.from(tabs);
  
  tabs.forEach((tab, index) => {
    tab.addEventListener('click', () => {
      const tabId = tab.id.replace('tab-', '');
      switchTab(tabId);
    });
    tab.addEventListener('keydown', event => {
      let targetIndex = index;
      if (event.key === 'ArrowRight') {
        targetIndex = (index + 1) % tabArray.length;
        event.preventDefault();
      } else if (event.key === 'ArrowLeft') {
        targetIndex = (index - 1 + tabArray.length) % tabArray.length;
        event.preventDefault();
      } else if (event.key === 'Home') {
        targetIndex = 0;
        event.preventDefault();
      } else if (event.key === 'End') {
        targetIndex = tabArray.length - 1;
        event.preventDefault();
      } else if (event.key === 'Enter' || event.key === ' ') {
        event.preventDefault();
        const tabId = tab.id.replace('tab-', '');
        switchTab(tabId);
        return;
      } else {
        return;
      }
      tabArray[targetIndex].focus();
    });
  });
}

async function init() {
  try {
    await fetchCsrfToken();
    const session = await fetch('/api/auth/get-session', { credentials: 'same-origin', cache: 'no-store' });
    const current = await session.json();
    if (!current?.user) { location.replace('/sign-in?returnTo=%2Fadmin'); return; }
    const verifiedAt = current.session?.twoFactorVerifiedAt && new Date(current.session.twoFactorVerifiedAt).getTime();
    const mfaFresh = current.user.twoFactorEnabled !== true || current.session?.twoFactorVerified === true
      && Number.isFinite(verifiedAt) && verifiedAt <= Date.now() + 30_000 && verifiedAt > Date.now() - 2 * 60 * 60_000;
    if (!mfaFresh) { location.replace('/mfa?returnTo=%2Fadmin'); return; }
    await api('/overview');
    $('console').hidden = false;
    status(`Signed in as ${current.user.email}.`);
    setupTabs();
    await refresh();
  } catch (error) {
    status(error.message === 'administrator MFA required'
      ? 'This account is not authorized for identity administration. Sign in with the approved owner account.'
      : error.message, true);
  }
}

function generateInviteId() {
  return `inv_${  Math.random().toString(36).slice(2, 10)  }${Date.now().toString(36)}`;
}

function getSelectedRealmIds() {
  return [...$('invite-realms').querySelectorAll('input:checked')].map(input => input.value);
}

function clearInviteForm(preserveRealms = false) {
  $('invite-name').value = '';
  $('invite-email').value = '';
  $('invitation-result').innerHTML = '';
  if (!preserveRealms) {
    $('invite-realms').querySelectorAll('input:checked').forEach(cb => cb.checked = false);
  }
  $('invite-name').focus();
}

$('realm-form').addEventListener('submit', async event => {
  event.preventDefault();
  const btn = event.target.querySelector('button[type="submit"]');
  setButtonLoading(btn, true);
  try {
    const name = $('realm-name').value.trim();
    const slug = $('realm-slug').value.trim();
    await post('/realms', { name, slug });
    event.target.reset();
    toastSuccess('Realm created', 'The new realm has been created successfully.');
    await refresh();
  } catch (error) { toastError('Failed to create realm', error.message); }
  finally { setButtonLoading(btn, false); }
});

$('users').addEventListener('click', async event => {
  const button = event.target.closest('button[data-user]');
  if (!button) return;
  if (button.dataset.action === 'subject') {
    setButtonLoading(button, true);
    try {
      const purpose = window.prompt('Purpose for this audited identity lookup:');
      if (!purpose || purpose.trim().length < 3) return;
      const result = await api(`/users/${encodeURIComponent(button.dataset.user)}/subject?purpose=${encodeURIComponent(purpose.trim())}`);
      await navigator.clipboard.writeText(`${result.subject}\n${result.issuer}`);
      toastSuccess('Identity details copied', 'Subject and issuer copied. This does not grant VMMS access.');
    } catch (error) { toastError('Could not copy subject', error.message); }
    finally { setButtonLoading(button, false); }
    return;
  }
  if (button.dataset.action === 'revoke' && !confirm('Remove this user from the realm, revoke its identity-provider tokens, and sign them out of connected apps? They may need to sign in again to other realms.')) return;
  setButtonLoading(button, true);
  try {
    const result = await post('/memberships', { userId: button.dataset.user, realmId: button.dataset.realm, action: button.dataset.action });
    let message = 'Realm access updated and connected sessions revoked.';
    if (result.warning) {
      message += ` Warning: ${  result.warning}`;
      toastWarning('Session revocation warning', message);
    } else {
      toastSuccess('Access updated', message);
    }
    await renderAccounts();
  } catch (error) { toastError('Failed to update access', error.message); }
  finally { setButtonLoading(button, false); }
});

$('client-form').addEventListener('submit', async event => {
  event.preventDefault();
  const btn = event.target.querySelector('button[type="submit"]');
  setButtonLoading(btn, true);
  try {
    await post('/clients/link', { realmId: $('client-realm').value, clientId: $('client-id').value.trim() });
    event.target.reset();
    toastSuccess('Client connected', 'OIDC client has been connected to the realm.');
    await refresh();
  } catch (error) { toastError('Failed to connect client', error.message); }
  finally { setButtonLoading(btn, false); }
});

$('new-client-form').addEventListener('submit', async event => {
  event.preventDefault();
  const output = $('new-client-result');
  output.textContent = '';
  const btn = $('register-assign-btn');
  setButtonLoading(btn, true);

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
    const response = await fetch('/api/auth/admin/oauth2/create-client', {
      method: 'POST', credentials: 'same-origin', cache: 'no-store',
      headers: { 'content-type': 'application/json' }, body: JSON.stringify(payload)
    });
    const client = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(client.message || client.error || `Client registration failed (${response.status}).`);
    const secret = client.client_secret || '';
    try {
      await post('/clients/link', { realmId: $('new-client-realm').value, clientId: client.client_id });
    } catch (error) {
      output.innerHTML = `<h3>Client created but not assigned</h3><p>It cannot authorize sign-ins until connected to a realm.</p><p>Client ID: <code>${esc(client.client_id)}</code></p>${secret ? `<p>Client secret (shown once): <code>${esc(secret)}</code></p><p>Copy it to the app server's encrypted environment now.</p>` : '<p>This public client has no secret.</p>'}`;
      throw new Error(`Client is unassigned and cannot authorize sign-ins. Connect client ID ${client.client_id} to a realm. ${error.message}`);
    }
    output.innerHTML = `<h3>Client registered and assigned</h3><p>Client ID: <code>${esc(client.client_id)}</code></p>${secret ? `<p>Client secret (shown once): <code>${esc(secret)}</code></p><p>Copy this secret directly to the app server's encrypted environment. It will not be saved here.</p>` : '<p>This public client has no secret. Keep PKCE enabled.</p>'}`;
    event.target.reset();
    toastSuccess('Client registered', 'OIDC client registered and assigned to realm.');
    await refresh();
  } catch (error) { toastError('Registration failed', error.message); }
  finally { setButtonLoading(btn, false); }
});

$('invite-form').addEventListener('submit', async event => {
  event.preventDefault();
  const btn = event.target.querySelector('button[type="submit"]');
  setButtonLoading(btn, true);
  try {
    const realmIds = getSelectedRealmIds();
    if (!realmIds.length) { toastError('Missing selection', 'Select at least one realm.'); return; }
    const invitation = await post('/invitations', { name: $('invite-name').value.trim(), email: $('invite-email').value.trim(), realmIds });
    $('invitation-result').innerHTML = `<p>Invitation created for <strong>${esc(invitation.email)}</strong>. Expires in seven days. Ask them to sign in with this exact Google email: <a href="${esc(invitation.signInUrl)}">${esc(invitation.signInUrl)}</a></p>`;
    sessionInvitations.push({ id: generateInviteId(), email: invitation.email, name: invitation.name, realmIds });
    renderSessionInvitations();
    clearInviteForm(true);
    if (invitation.emailSent) {
      toastSuccess('Invitation sent', `Invitation created for ${invitation.email}. Email has been sent.`);
    } else {
      toastWarning('Invitation created', `Invitation created for ${invitation.email}, but email delivery failed.`);
    }
    await renderInvitations();
  } catch (error) { toastError('Failed to create invitation', error.message); }
  finally { setButtonLoading(btn, false); }
});

$('invite-add-another').addEventListener('click', () => {
  clearInviteForm(true);
});

$('invitations').addEventListener('click', async event => {
  const sendButton = event.target.closest('[data-send-invite]');
  if (sendButton) {
    setButtonLoading(sendButton, true);
    try {
      const result = await post('/invitations/send', { id: sendButton.dataset.sendInvite });
      if (result.emailSent) {
        toastSuccess('Email sent', 'Invitation email has been resent.');
      } else {
        toastWarning('Email failed', 'Invitation remains active, but email delivery failed.');
      }
    } catch (error) { toastError('Failed to resend', error.message); }
    finally { setButtonLoading(sendButton, false); }
    return;
  }
  const button = event.target.closest('[data-revoke-invite]');
  if (!button) return;
  setButtonLoading(button, true);
  try {
    await post('/invitations/revoke', { id: button.dataset.revokeInvite });
    toastSuccess('Invitation revoked', 'The invitation has been revoked.');
    await renderInvitations();
  } catch (error) { toastError('Failed to revoke', error.message); }
  finally { setButtonLoading(button, false); }
});

$('session-invitations').addEventListener('click', event => {
  const button = event.target.closest('[data-remove-session-invite]');
  if (!button) return;
  sessionInvitations = sessionInvitations.filter(inv => inv.id !== button.dataset.removeSessionInvite);
  renderSessionInvitations();
});

$('realms').addEventListener('click', async event => {
  const button = event.target.closest('[data-realm-status]');
  if (!button) return;
  if (button.dataset.status === 'suspended' && !confirm('Suspend this realm and revoke identity-provider tokens for all its apps?')) return;
  setButtonLoading(button, true);
  try {
    await post('/realms/status', { realmId: button.dataset.realmStatus, status: button.dataset.status });
    toastSuccess('Realm updated', `Realm ${button.dataset.status}.`);
    await refresh();
  } catch (error) { toastError('Failed to update realm', error.message); }
  finally { setButtonLoading(button, false); }
});

$('clients').addEventListener('click', async event => {
  const button = event.target.closest('[data-client-status]');
  if (!button) return;
  const disabling = button.dataset.disabled === 'true';
  if (disabling && !confirm('Disable this client and revoke its identity-provider tokens?')) return;
  setButtonLoading(button, true);
  try {
    await post('/clients/status', { clientId: button.dataset.clientStatus, disabled: disabling });
    toastSuccess('Client updated', `OIDC client ${disabling ? 'disabled' : 'enabled'}.`);
    await renderClients();
  } catch (error) { toastError('Failed to update client', error.message); }
  finally { setButtonLoading(button, false); }
});

$('user-search').addEventListener('input', () => {
  clearTimeout(window.searchTimer);
  window.searchTimer = setTimeout(() => renderAccounts().catch(e => toastError('Search failed', e.message)), 250);
});

$('signout').addEventListener('click', async () => {
  const btn = $('signout');
  setButtonLoading(btn, true);
  try {
    await fetch('/api/auth/sign-out', { method: 'POST', headers: { 'content-type': 'application/json' }, credentials: 'same-origin', body: '{}' });
    toastSuccess('Signed out', 'You have been signed out successfully.');
    setTimeout(() => location.assign('/sign-in'), 1000);
  } catch (error) { toastError('Sign out failed', error.message); }
  finally { setButtonLoading(btn, false); }
});

init();
