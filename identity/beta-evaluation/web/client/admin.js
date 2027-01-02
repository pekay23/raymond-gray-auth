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
  } catch {
    // The next request reports any authorization failure.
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

  // An authorization failure does not prove that a mutation is safe to repeat.
  const { response, body } = await makeRequest(csrfToken);
  if (!response.ok) throw new Error(body.error || `Request failed (${response.status})`);
  return body;
}

const post = (path, data) => api(path, { method: 'POST', headers: { 'x-requested-with': 'fetch' }, body: JSON.stringify(data) });

let realms = [];
let users = [];
let canSuspendIdentity = false;
let currentIdentityId = null;
let clients = [];
let invitations = [];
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

const tableColumns = {
  users: ['name', 'email', 'status'], realms: ['name', 'slug', 'status', 'members', 'apps'],
  invitations: ['email', 'name', 'status', '', 'created'],
  clients: ['name', 'realm', 'type', 'status', 'clientId'],
  audit: ['time', 'action', 'actor', 'target', 'purpose', 'outcome']
};
const tableSorts = new Map([['audit', { column: 'time', direction: 'desc' }]]);
function tableSort(key) {
  if (!tableSorts.has(key)) tableSorts.set(key, { column: tableColumns[key][0], direction: 'asc' });
  return tableSorts.get(key);
}
function createTable(headers, rows, emptyMessage = 'No data.', key = '') {
  if (!rows.length) return `<p class="empty-state">${esc(emptyMessage)}</p>`;
  const sort = key ? tableSort(key) : null;
  const columns = tableColumns[key] || [];
  const thead = `<thead><tr>${headers.map((h, i) => {
    const column = columns[i];
    if (!column) return `<th scope="col">${esc(h)}</th>`;
    const active = sort.column === column;
    return `<th scope="col" aria-sort="${active ? (sort.direction === 'asc' ? 'ascending' : 'descending') : 'none'}"><button type="button" class="table-sort" data-sort-table="${key}" data-sort-column="${column}">${esc(h)} <span aria-hidden="true">${active ? (sort.direction === 'asc' ? '↑' : '↓') : '↕'}</span></button></th>`;
  }).join('')}</tr></thead>`;
  const mobileSort = key ? `<div class="mobile-table-sort"><label>Sort by <select data-sort-select="${key}">${columns.map((column, i) => column ? `<option value="${column}" ${sort.column === column ? 'selected' : ''}>${esc(headers[i])}</option>` : '').join('')}</select></label><button type="button" class="secondary" data-sort-direction="${key}">${sort.direction === 'asc' ? 'Ascending' : 'Descending'}</button></div>` : '';
  const tbody = `<tbody>${rows.map(r => `<tr>${r.map((c, i) => `<td data-label="${esc(headers[i])}">${c}</td>`).join('')}</tr>`).join('')}</tbody>`;
  return `${mobileSort}<table class="data-table">${thead}${tbody}</table>`;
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

const pageStates = new Map();
async function listPage(path, key, query = '') {
  let state = pageStates.get(key);
  if (!state || state.query !== query) {
    state = { query, cursors: [''], index: 0, next: null, request: 0 };
    pageStates.set(key, state);
  }
  const request = ++state.request;
  const params = new URLSearchParams(query);
  const sort = tableSort(key);
  params.set('sort', sort.column);
  params.set('direction', sort.direction);
  params.set('limit', '20');
  if (state.cursors[state.index]) params.set('cursor', state.cursors[state.index]);
  const data = await api(path + (params.size ? `?${  params}` : ''));
  if (request !== state.request || pageStates.get(key) !== state) return null;
  state.next = data.nextCursor || null;
  let controls = document.getElementById(`${key  }-pages`);
  if (!controls) {
    controls = document.createElement('div'); controls.id = `${key  }-pages`; controls.className = 'actions';
    $(key).after(controls);
  }
  controls.replaceChildren();
  {
    const prev = document.createElement('button'); prev.type = 'button'; prev.className = 'secondary'; prev.textContent = 'Previous';
    prev.disabled = state.index === 0;
    prev.onclick = () => { state.index--; reloadList(key); };
    const next = document.createElement('button'); next.type = 'button'; next.className = 'secondary'; next.textContent = 'Next';
    next.disabled = !state.next;
    next.onclick = () => { state.cursors = state.cursors.slice(0, state.index + 1); state.cursors.push(state.next); state.index++; reloadList(key); };
    controls.append(prev, document.createTextNode(`Page ${state.index + 1}`), next);
  }
  return data;
}
function reloadList(key) {
  const render = { users: renderAccounts, invitations: renderInvitations, clients: renderClients }[key];
  render().catch(error => status(error.message, true));
}
async function allRealms() {
  const items = [];
  let cursor = '';
  do {
    const data = await api(`/realms${  cursor ? `?cursor=${  encodeURIComponent(cursor)}` : ''}`);
    items.push(...data.realms);
    cursor = data.nextCursor || '';
  } while (cursor);
  return items;
}

async function refresh() {
  realms = await allRealms();

  renderRealms();
  updateRealmSelects();
  updateInviteRealms();
  await Promise.allSettled([renderAccounts(), renderInvitations(), renderClients()]);
  renderCurrentDetail();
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
  const sort = tableSort('realms');
  const field = { name: 'name', slug: 'slug', status: 'status', members: 'memberCount', apps: 'clientCount' }[sort.column];
  const sorted = [...realms].sort((a, b) => {
    const x = a[field], y = b[field];
    const comparison = typeof x === 'number' ? x - y : String(x).localeCompare(String(y));
    return (sort.direction === 'asc' ? comparison : -comparison) || String(a.id).localeCompare(String(b.id));
  });
  const pages = Math.max(1, Math.ceil(sorted.length / 20));
  realmPage = Math.min(realmPage, pages - 1);
  const rows = sorted.slice(realmPage * 20, (realmPage + 1) * 20).map(r => [
    `<a href="#detail/realms/${encodeURIComponent(r.id)}">${esc(r.name)}</a>`,
    esc(r.slug),
    getStatusBadge(r.status),
    `<span class="tabular-nums">${r.memberCount}</span>`,
    `<span class="tabular-nums">${r.clientCount}</span>`,
    `<button type="button" class="action-btn" data-realm-status="${esc(r.id)}" data-status="${r.status === 'active' ? 'suspended' : 'active'}" aria-label="${r.status === 'active' ? 'Suspend' : 'Reactivate'} ${esc(r.name)}">${r.status === 'active' ? 'Suspend' : 'Reactivate'}</button>`
  ]);
  $('realms').innerHTML = createTable(
    ['Name', 'Slug', 'Status', 'Members', 'Apps', 'Action'],
    rows,
    'No realms yet. Create your first realm above.', 'realms'
  );
  renderLocalPages('realms', realmPage, pages, page => { realmPage = page; renderRealms(); });
}

let realmPage = 0;
function renderLocalPages(key, page, pages, change) {
  let controls = $(`${key}-pages`);
  if (!controls) {
    controls = document.createElement('div'); controls.id = `${key}-pages`; controls.className = 'actions';
    $(key).after(controls);
  }
  controls.replaceChildren();
  for (const [label, index] of [['Previous', page - 1], ['Next', page + 1]]) {
    const button = document.createElement('button'); button.type = 'button'; button.className = 'secondary';
    button.textContent = label; button.disabled = index < 0 || index >= pages; button.onclick = () => change(index);
    controls.append(button);
    if (label === 'Previous') controls.append(document.createTextNode(`Page ${page + 1} of ${pages}`));
  }
}

async function renderAccounts() {
  try {
    const data = await listPage('/users', 'users', new URLSearchParams({ q: $('user-search').value }).toString());
    if (!data) return;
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
      }).map((action, i) => `<div class="membership"><span>${esc(realms[i].name)}</span>${action}</div>`).join('');

      return [
        `<a href="#detail/accounts/${encodeURIComponent(u.id)}">${esc(u.name)}</a>`,
        esc(u.email),
        u.banned ? '<span class="badge badge-unverified">Suspended</span>' : u.emailVerified ? '<span class="badge badge-verified">Verified</span>' : '<span class="badge badge-unverified">Unverified</span>',
        realms.length ? membershipCells : '<span class="muted">No realms</span>',
        `<button type="button" class="action-btn" data-user="${esc(u.id)}" data-action="subject" aria-label="Copy OIDC subject for ${esc(u.name)}">Copy subject</button>`,
        canSuspendIdentity && u.id !== currentIdentityId
          ? `<button type="button" class="action-btn ${u.banned ? '' : 'action-btn-danger'}" data-user="${esc(u.id)}" data-action="identity-status">${u.banned ? 'Reinstate identity' : 'Suspend identity'}</button>`
          : '',
        canSuspendIdentity && u.id !== currentIdentityId
          ? `<button type="button" class="action-btn" data-user="${esc(u.id)}" data-action="factor-recovery">Request factor recovery</button>`
          : ''
      ];
    });

    const headers = ['Name', 'Email', 'Status', realms.length ? 'Realm actions' : '', 'OIDC subject', 'Identity action', 'Factor recovery'];
    $('users').innerHTML = createTable(headers, rows, 'No accounts match.', 'users');
    await renderRecoveryRequests();
  } catch (error) {
    $('users').innerHTML = `<p class="empty-state" data-error>Failed to load accounts: ${esc(error.message)}</p>`;
    throw error;
  }
}

async function renderInvitations() {
  try {
    const data = await listPage('/invitations', 'invitations');
    if (!data) return;
    invitations = data.invitations;
    const rows = invitations.map(i => [
      `<a href="#detail/invitations/${encodeURIComponent(i.id)}">${esc(i.email)}</a>`,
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
      'No invitations yet.', 'invitations'
    );
  } catch (error) {
    $('invitations').innerHTML = `<p class="empty-state" data-error>Failed to load invitations: ${esc(error.message)}</p>`;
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
    const data = await listPage('/clients', 'clients');
    if (!data) return;
    clients = data.clients;
    const rows = clients.map(c => [
      `<a href="#app-edit/${encodeURIComponent(c.clientId)}">${esc(c.name || c.clientId)}</a>`,
      esc(c.realmName),
      esc(c.applicationType || 'OIDC'),
      c.disabled ? getStatusBadge('disabled') : getStatusBadge('enabled'),
      `<code>${esc(c.clientId)}</code>`,
      (c.redirectUris || []).map(uri => `<code>${esc(uri)}</code>`).join('<br>'),
      c.backchannelLogoutUri ? `<code>${esc(c.backchannelLogoutUri)}</code>` : '--',
      `<div class="btn-group"><a class="action-btn" href="#app-edit/${encodeURIComponent(c.clientId)}">Edit</a>${c.hasSecret ? `<a class="action-btn" href="#app-edit/${encodeURIComponent(c.clientId)}/secret">Manage secret</a>` : ''}<button type="button" class="action-btn ${c.disabled ? '' : 'action-btn-danger'}" data-client-status="${esc(c.clientId)}" data-disabled="${c.disabled ? 'false' : 'true'}" aria-label="${c.disabled ? 'Enable' : 'Disable'} ${esc(c.name || c.clientId)}">${c.disabled ? 'Enable' : 'Disable'}</button></div>`
    ]);
    $('clients').innerHTML = createTable(
      ['Name', 'Realm', 'Type', 'Status', 'Client ID', 'Redirect URIs', 'Back-channel Logout', 'Action'],
      rows,
      'No applications connected.', 'clients'
    );
  } catch (error) {
    $('clients').innerHTML = `<p class="empty-state" data-error>Failed to load clients: ${esc(error.message)}</p>`;
    throw error;
  }
}

async function init() {
  try {
    await fetchCsrfToken();
    const session = await fetch('/api/auth/get-session', { credentials: 'same-origin', cache: 'no-store' });
    const current = await session.json();
    if (!current?.user) { location.replace('/sign-in?returnTo=%2Fadmin'); return; }
    const eligibility = await api('/eligibility');
    if (eligibility.eligible !== true) { status('This account is not authorized for identity administration.', true); return; }
    const verifiedAt = current.session?.twoFactorVerifiedAt && new Date(current.session.twoFactorVerifiedAt).getTime();
    const mfaFresh = current.user.twoFactorEnabled === true && current.session?.twoFactorVerified === true
      && Number.isFinite(verifiedAt) && verifiedAt <= Date.now() + 30_000 && verifiedAt > Date.now() - 10 * 60_000;
    if (!mfaFresh) { location.replace('/mfa?returnTo=%2Fadmin'); return; }
    canSuspendIdentity = eligibility.canSuspend === true;
    currentIdentityId = current.user.id;
    const overview = await api('/overview');
    $('dashboard-counts').innerHTML = [['Accounts', overview.users, 'accounts'], ['Realms', overview.realms, 'realms'], ['Applications', overview.clients, 'applications']].map(([label, count, link]) => `<a href="#${link}" class="summary-card"><strong>${esc(count)}</strong>${label}</a>`).join('');
    $('console').hidden = false;
    $('return-account').hidden = true;
    status('');
    openPortal(current.user.email);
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
    location.hash = 'realms';
    toastSuccess('Realm created', 'The new realm has been created successfully.');
    await refresh();
  } catch (error) { toastError('Failed to create realm', error.message); }
  finally { setButtonLoading(btn, false); }
});

function confirmFactorRecovery({ user, request }) {
  const dialog = document.createElement('dialog');
  dialog.innerHTML = '<form method="dialog"><h2></h2><p></p><label class="case-input">Case reference <input name="caseReference" placeholder="CASE-1234"></label><label><input type="checkbox" name="verified" required> I independently verified this identity using the approved process.</label><div class="btn-group"><button value="cancel" formnovalidate>Cancel</button><button value="confirm">Confirm</button></div></form>';
  dialog.querySelector('h2').textContent = request ? 'Approve factor recovery' : 'Request factor recovery';
  dialog.querySelector('p').textContent = request
    ? `Approve ${request.caseReference} for ${request.email}? This removes enrolled factors and suspends the identity until reinstatement.`
    : `Request recovery for ${user.name}? A different authorized reviewer must independently approve it.`;
  const reference = dialog.querySelector('.case-input');
  reference.hidden = Boolean(request);
  const input = dialog.querySelector('[name=caseReference]');
  if (request) input.value = request.caseReference;
  const form = dialog.querySelector('form');
  form.addEventListener('submit', event => {
    if (event.submitter?.value !== 'confirm') return;
    if (!/^CASE-[A-Z0-9-]{4,64}$/.test(input.value.trim())) {
      event.preventDefault(); input.setCustomValidity('Enter an opaque reference such as CASE-1234.'); input.reportValidity();
    }
  });
  input.addEventListener('input', () => input.setCustomValidity(''));
  document.body.append(dialog);
  return new Promise(resolve => {
    dialog.addEventListener('close', () => {
      const result = dialog.returnValue === 'confirm'
        ? request ? { id: request.id, identityVerified: true }
          : { userId: user.id, caseReference: input.value.trim(), identityVerified: true }
        : null;
      dialog.remove(); resolve(result);
    }, { once: true });
    dialog.showModal();
  });
}

async function renderRecoveryRequests() {
  let section = $('factor-recovery-requests');
  if (!section) {
    section = document.createElement('section');
    section.id = 'factor-recovery-requests';
    $('users').before(section);
  }
  try {
    const { requests } = await api('/recovery');
    section.replaceChildren();
    if (!requests.length) return;
    const title = document.createElement('h3'); title.textContent = 'Pending factor recovery'; section.append(title);
    for (const request of requests) {
      const row = document.createElement('p');
      row.textContent = `${request.email} · ${request.caseReference} · ${formatDate(request.expiresAt)} `;
      if (request.requestedBy !== currentIdentityId && request.userId !== currentIdentityId) {
        const button = document.createElement('button');
        button.type = 'button'; button.className = 'action-btn action-btn-danger'; button.textContent = 'Review recovery';
        button.addEventListener('click', async () => {
          const approval = await confirmFactorRecovery({ request });
          if (!approval) return;
          setButtonLoading(button, true);
          try {
            await post('/recovery/approve', approval);
            toastSuccess('Recovery approved', 'Factors were removed and the identity remains suspended.');
            await renderAccounts();
          } catch (error) { toastError('Recovery failed', error.message); }
          finally { setButtonLoading(button, false); }
        });
        row.append(button);
      }
      section.append(row);
    }
  } catch { section.textContent = 'Unable to load pending recovery requests.'; }
}

function confirmIdentityStatus(user) {
  const suspended = !user.banned;
  const dialog = document.createElement('dialog');
  dialog.innerHTML = '<form method="dialog"><h2></h2><p></p><label>Reason <select name="reason"></select></label><div class="btn-group"><button value="cancel">Cancel</button><button value="confirm">Confirm</button></div></form>';
  dialog.querySelector('h2').textContent = suspended ? 'Suspend central identity' : 'Reinstate central identity';
  dialog.querySelector('p').textContent = suspended
    ? `Suspend ${user.name}? All identity sessions and stored tokens will be revoked. Application sessions may require separate revocation.`
    : `Reinstate ${user.name}? Previously revoked sessions and tokens will remain revoked.`;
  const select = dialog.querySelector('select');
  for (const [value, label] of suspended ? [['security_incident', 'Security incident'], ['departure', 'Departure']] : [['reinstatement', 'Reinstatement']]) {
    const option = document.createElement('option');
    option.value = value; option.textContent = label; select.append(option);
  }
  document.body.append(dialog);
  return new Promise(resolve => {
    dialog.addEventListener('close', () => {
      const result = dialog.returnValue === 'confirm' ? { userId: user.id, suspended, reason: select.value } : null;
      dialog.remove(); resolve(result);
    }, { once: true });
    dialog.showModal();
  });
}

$('users').addEventListener('click', async event => {
  const button = event.target.closest('button[data-user]');
  if (!button) return;
  if (button.dataset.action === 'factor-recovery') {
    const user = users.find(item => item.id === button.dataset.user);
    if (!user) return;
    const request = await confirmFactorRecovery({ user });
    if (!request) return;
    setButtonLoading(button, true);
    try {
      await post('/recovery/request', request);
      toastSuccess('Recovery requested', 'A different authorized reviewer must approve this request.');
      await renderAccounts();
    } catch (error) { toastError('Recovery request failed', error.message); }
    finally { setButtonLoading(button, false); }
    return;
  }
  if (button.dataset.action === 'identity-status') {
    const user = users.find(item => item.id === button.dataset.user);
    if (!user) return;
    const change = await confirmIdentityStatus(user);
    if (!change) return;
    setButtonLoading(button, true);
    try {
      await post('/user-status', change);
      toastSuccess('Identity updated', change.suspended ? 'Central sessions and stored tokens were revoked.' : 'Identity reinstated.');
      await renderAccounts();
    } catch (error) { toastError('Identity update failed', error.message); }
    finally { setButtonLoading(button, false); }
    return;
  }
  if (button.dataset.action === 'subject') {
    openSubjectLookup(button);
    return;
  }
  if (button.dataset.action === 'revoke' && !confirm(`${button.getAttribute('aria-label')}? This revokes identity sessions and may require signing in to other realms again.`)) return;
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
    if (!confirm(`Register ${payload.client_name} in ${$('new-client-realm').selectedOptions[0].textContent}?\nRedirects: ${redirects.join(', ')}\nLogout: ${[...logout, backchannel].filter(Boolean).join(', ') || 'None'}`)) return;
    const response = await fetch('/api/auth/admin/oauth2/create-client', {
      method: 'POST', credentials: 'same-origin', cache: 'no-store',
      headers: { 'content-type': 'application/json' }, body: JSON.stringify(payload)
    });
    const client = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(client.message || client.error || `Client registration failed (${response.status}).`);
    const secret = client.client_secret || '';
    const auditWarning = response.headers.get('x-auth-audit-pending') === 'true'
      ? `<p role="alert">Audit review required. Operation ${esc(response.headers.get('x-auth-operation') || 'unknown')}.</p>` : '';
    try {
      await post('/clients/link', { realmId: $('new-client-realm').value, clientId: client.client_id });
    } catch (error) {
      output.innerHTML = `<h3>Client created but not assigned</h3><p>It cannot authorize sign-ins until connected to a realm.</p><p>Client ID: <code>${esc(client.client_id)}</code></p><div class="secret-view"></div>${auditWarning}`;
      if (secret) showSecret(output.querySelector('.secret-view'), secret);
      throw new Error(`Client is unassigned and cannot authorize sign-ins. Connect client ID ${client.client_id} to a realm. ${error.message}`);
    }
    output.innerHTML = `<h3>Client registered and assigned</h3><p>Client ID: <code>${esc(client.client_id)}</code></p><div class="secret-view"></div>${auditWarning}`;
    if (secret) showSecret(output.querySelector('.secret-view'), secret);
    event.target.reset();
    if (auditWarning) {
      output.scrollIntoView({ block: 'nearest' });
      toastError('Audit review required', 'Client registered. Review the operation shown in the registration result.');
    } else {
      toastSuccess('Client registered', 'OIDC client registered and assigned to realm.');
    }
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
    const selected = realms.filter(realm => realmIds.includes(realm.id)).map(realm => realm.name);
    if (!confirm(`Invite ${$('invite-email').value.trim()} to ${selected.join(', ')}?`)) return;
    const invitation = await post('/invitations', { name: $('invite-name').value.trim(), email: $('invite-email').value.trim(), realmIds });
    clearInviteForm(false);
    $('invitation-result').innerHTML = `<p>Invitation created for <strong>${esc(invitation.email)}</strong>. Expires in seven days. Ask them to sign in with this exact Google email: <a href="${esc(invitation.signInUrl)}">${esc(invitation.signInUrl)}</a></p>`;
    sessionInvitations.push({ id: generateInviteId(), email: invitation.email, name: invitation.name, realmIds });
    renderSessionInvitations();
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
    const response = await fetch('/api/auth/sign-out', { method: 'POST', headers: { 'content-type': 'application/json' }, credentials: 'same-origin', body: '{}' });
    if (!response.ok) throw new Error('Sign-out request failed.');
    location.replace('/sign-in');
  } catch {
    setButtonLoading(btn, false);
    toastError('Sign out failed', 'Your session may still be active. Please try again.');
  }
});

let subjectUserId = null;
let subjectTrigger = null;
const subjectDialog = $('subject-dialog');

function resetSubjectLookup() {
  subjectUserId = null;
  $('subject-form').reset();
  $('subject-form').hidden = false;
  $('subject-result').hidden = true;
  $('subject-value').value = '';
  $('subject-message').textContent = '';
  $('subject-lookup').disabled = false;
}

function openSubjectLookup(button) {
  resetSubjectLookup();
  subjectUserId = button.dataset.user;
  subjectTrigger = button;
  $('subject-account').textContent = button.getAttribute('aria-label') || 'Account identity lookup';
  if (typeof subjectDialog.showModal === 'function') subjectDialog.showModal();
  else subjectDialog.setAttribute('open', '');
  $('subject-purpose').focus();
}

function closeSubjectLookup() {
  if (typeof subjectDialog.close === 'function') subjectDialog.close();
  else {
    subjectDialog.removeAttribute('open');
    resetSubjectLookup();
    subjectTrigger?.focus();
    subjectTrigger = null;
  }
}
subjectDialog.addEventListener('close', () => {
  resetSubjectLookup();
  subjectTrigger?.focus();
  subjectTrigger = null;
});
$('subject-close').addEventListener('click', closeSubjectLookup);
$('subject-form').addEventListener('submit', async event => {
  event.preventDefault();
  const purpose = $('subject-purpose').value.trim();
  if (!subjectUserId || purpose.length < 3) {
    $('subject-message').textContent = 'Enter a purpose of at least three characters.';
    return;
  }
  const userId = subjectUserId;
  $('subject-lookup').disabled = true;
  try {
    const result = await api(`/users/${encodeURIComponent(userId)}/subject?purpose=${encodeURIComponent(purpose)}`);
    if (subjectUserId !== userId) return;
    $('subject-value').value = `${result.subject}\n${result.issuer}`;
    $('subject-form').hidden = true;
    $('subject-result').hidden = false;
    $('subject-message').textContent = 'Lookup recorded. Copy the details below.';
    $('subject-copy').focus();
  } catch (error) { $('subject-message').textContent = error.message; }
  finally { $('subject-lookup').disabled = false; }
});
$('subject-copy').addEventListener('click', async () => {
  try {
    if (!navigator.clipboard?.writeText) throw new Error('Clipboard unavailable');
    await navigator.clipboard.writeText($('subject-value').value);
    $('subject-message').textContent = 'Subject and issuer copied.';
  } catch {
    $('subject-value').focus();
    $('subject-value').select();
    $('subject-message').textContent = 'Clipboard access is unavailable. Copy the selected details manually.';
  }
});

function showSecret(container, value) {
  if (!container || !value) return;
  container.replaceChildren();
  const note = document.createElement('p');
  note.textContent = 'New secret. Available for 60 seconds. Store it securely on the application server.';
  const field = document.createElement('input');
  field.type = 'password'; field.readOnly = true; field.value = value;
  field.setAttribute('aria-label', 'Temporary client secret');
  const reveal = document.createElement('button'); reveal.type = 'button'; reveal.className = 'secondary'; reveal.textContent = 'Show secret';
  const copy = document.createElement('button'); copy.type = 'button'; copy.className = 'secondary'; copy.textContent = 'Copy secret';
  const clear = () => { field.value = ''; value = ''; container.replaceChildren(); };
  reveal.onclick = () => { field.type = field.type === 'password' ? 'text' : 'password'; reveal.textContent = field.type === 'password' ? 'Show secret' : 'Hide secret'; };
  copy.onclick = async () => { try { await navigator.clipboard.writeText(value); toastSuccess('Copied', 'Secret copied to clipboard.'); } catch { toastError('Copy failed', 'Show the secret and copy it manually.'); } };
  container.append(note, field, reveal, copy);
  const timer = setTimeout(clear, 60000);
  window.addEventListener('hashchange', () => { clearTimeout(timer); clear(); }, { once: true });
}

let editingClient = null;
async function renderCurrentDetail() {
  const [page, kind, rawId] = location.hash.slice(1).split('/');
  if (page === 'app-edit') {
    const id = decodeURIComponent(kind || '');
    editingClient = clients.find(c => c.clientId === id) || null;
    if (!editingClient && id) {
      $('edit-client-form').hidden = true; $('rotate-secret').hidden = true;
      try {
        const { record } = await api(`/record?type=applications&id=${  encodeURIComponent(id)}`);
        if (location.hash.split('/')[1] !== kind) return;
        editingClient = record;
      } catch { /* Display the unavailable state below. */ }
    }
    $('edit-client-id').textContent = editingClient ? `Client ID · ${  id}` : 'Application not found in loaded records.';
    $('edit-client-form').hidden = !editingClient;
    $('rotate-secret').hidden = !editingClient?.hasSecret;
    $('secret-availability').textContent = editingClient?.hasSecret
      ? 'Stored secrets cannot be viewed. Rotate to issue a new secret.'
      : 'This client has no stored secret to rotate.';
    if (!editingClient) return;
    $('edit-name').value = editingClient.name || '';
    $('edit-redirects').value = (editingClient.redirectUris || []).join('\n');
    $('edit-logout').value = (editingClient.postLogoutRedirectUris || []).join('\n');
    $('edit-backchannel').value = editingClient.backchannelLogoutUri || '';
    if (rawId === 'secret') requestAnimationFrame(() => $('rotate-secret').focus());
  }
  if (page === 'detail') {
    const id = decodeURIComponent(rawId || '');
    const list = kind === 'accounts' ? users : kind === 'realms' ? realms : kind === 'invitations' ? invitations : [];
    let item = list.find(x => x.id === id);
    if (!item && id && ['accounts', 'realms', 'invitations'].includes(kind)) {
      try {
        const result = await api(`/record?type=${  kind  }&id=${  encodeURIComponent(id)}`);
        if (location.hash.split('/')[2] !== rawId) return;
        item = result.record;
      } catch { /* Display the unavailable state below. */ }
    }
    $('detail-back').href = `#${  ['accounts','realms','invitations'].includes(kind) ? kind : 'dashboard'}`;
    $('detail-title').textContent = item?.name || item?.email || 'Record unavailable';
    $('detail-fields').replaceChildren();
    if (!item) return;
    for (const [key, value] of Object.entries(item)) {
      const dt = document.createElement('dt'); dt.textContent = key;
      const dd = document.createElement('dd'); dd.textContent = typeof value === 'object' ? JSON.stringify(value) : String(value ?? '—');
      $('detail-fields').append(dt, dd);
    }
  }
}
let auditRequest = 0;
async function loadAudit(offset = 0) {
  const request = ++auditRequest;
  const sort = tableSort('audit');
  try {
    const data = await api(`/audit?${new URLSearchParams({ offset, limit: 20, sort: sort.column, direction: sort.direction })}`);
    if (request !== auditRequest) return;
    $('audit-events').innerHTML = createTable(['Time','Action','Actor','Target','Purpose','Outcome'], data.events.map(e =>
      [esc(formatDate(e.createdAt)), esc(e.action), esc(e.actorEmail), esc(`${e.targetType} · ${e.targetId}`), esc(e.purpose), esc(e.outcome)]), 'No recorded events.', 'audit');
    $('audit-page').textContent = `Page ${Math.floor(offset / 20) + 1}`;
    $('audit-next').disabled = data.nextOffset === null;
    $('audit-next').onclick = () => loadAudit(data.nextOffset);
    $('audit-first').disabled = offset === 0;
    $('audit-first').onclick = () => loadAudit(Math.max(0, offset - 20));
  } catch (error) { if (request === auditRequest) $('audit-events').textContent = `Unable to load audit events. ${error.message}`; }
}

function changeTableSort(key, column, toggle = false) {
  if (!tableColumns[key]?.includes(column)) return;
  const current = tableSort(key);
  tableSorts.set(key, { column, direction: current.column === column && toggle ? (current.direction === 'asc' ? 'desc' : 'asc') : current.column === column ? current.direction : 'asc' });
  if (key === 'audit') loadAudit(0);
  else if (key === 'realms') { realmPage = 0; renderRealms(); }
  else { pageStates.delete(key); reloadList(key); }
}
document.addEventListener('click', event => {
  const header = event.target.closest('[data-sort-table]');
  if (header) changeTableSort(header.dataset.sortTable, header.dataset.sortColumn, true);
  const direction = event.target.closest('[data-sort-direction]');
  if (direction) {
    const key = direction.dataset.sortDirection;
    changeTableSort(key, tableSort(key).column, true);
  }
});
document.addEventListener('change', event => {
  const select = event.target.closest('[data-sort-select]');
  if (select) changeTableSort(select.dataset.sortSelect, select.value);
});
async function loadSettings() {
  const target = $('service-settings'); target.replaceChildren();
  try {
    const response = await fetch('/api/auth/managed/capabilities', { cache: 'no-store' });
    if (!response.ok) throw new Error('Could not load service settings.');
    const caps = await response.json();
    for (const [key, value] of [['Issuer', `${location.origin  }/api/auth`], ['Providers', caps.providers.join(', ') || 'Password'], ['Passkeys', caps.passkeys ? 'Available' : 'Unavailable']]) {
      const dt = document.createElement('dt'); dt.textContent = key;
      const dd = document.createElement('dd'); dd.textContent = value; target.append(dt, dd);
    }
  } catch (error) { target.textContent = error.message; }
  await loadPendingOperations();
}
async function loadPendingOperations() {
  const target = $('pending-operations');
  target.textContent = 'Loading pending operations…';
  try {
    const { operations } = await api('/client-operations');
    target.replaceChildren();
    if (!operations.length) { target.textContent = 'No pending client operations.'; return; }
    for (const operation of operations) {
      const row = document.createElement('div');
      const label = document.createElement('p');
      label.textContent = `${operation.action} · ${operation.clientId} · ${operation.createdAt}`;
      const input = document.createElement('input');
      input.setAttribute('aria-label', 'Resolution reason');
      input.placeholder = 'Reason for resolution';
      input.maxLength = 200;
      const button = document.createElement('button');
      button.type = 'button';
      button.textContent = 'Resolve after review';
      button.onclick = async () => {
        if (input.value.trim().length < 10 || !confirm('Have you independently verified the provider state?')) return;
        button.disabled = true;
        try {
          await post('/client-operations/resolve', { id: operation.id, reason: input.value.trim(), confirmed: true });
          await loadPendingOperations();
        } catch (error) { toastError('Resolution failed', error.message); button.disabled = false; }
      };
      row.append(label, input, button); target.append(row);
    }
  } catch { target.textContent = 'Pending operations could not be loaded. Refresh to retry.'; }
}
window.addEventListener('portal:navigate', () => {
  renderCurrentDetail();
  if (location.hash === '#audit') loadAudit();
  if (location.hash === '#settings') loadSettings();
});
$('edit-client-form').addEventListener('submit', async event => {
  event.preventDefault();
  if (!editingClient) return;
  const lines = id => $(id).value.split(/\r?\n/).map(x => x.trim()).filter(Boolean);
  if (!confirm('Save application configuration changes? Incorrect redirect URLs can interrupt sign-in.')) return;
  try {
    const result = await post('/clients/update', { clientId: editingClient.clientId, name: $('edit-name').value,
      redirectUris: lines('edit-redirects'), logoutUris: lines('edit-logout'), backchannel: $('edit-backchannel').value.trim() });
    if (result.auditPending) toastWarning('Review required', 'Configuration saved. Review the pending operation in Settings.');
    else toastSuccess('Application updated', 'Configuration saved.');
    await renderClients();
  } catch (error) { toastError('Update failed', error.message); }
});
$('rotate-secret').addEventListener('click', async () => {
  if (!editingClient || !confirm('Rotate this client secret? The previous secret will stop working immediately.')) return;
  const button = $('rotate-secret'); setButtonLoading(button, true);
  try {
    const result = await post('/clients/rotate', { clientId: editingClient.clientId });
    showSecret($('rotated-secret'), result.clientSecret);
    if (result.auditPending) toastWarning('Review required', 'Rotation succeeded. Save the new secret securely and review the pending operation in Settings.');
  } catch (error) { toastError('Rotation failed', error.message); }
  finally { setButtonLoading(button, false); }
});
init();
