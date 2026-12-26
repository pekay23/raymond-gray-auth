(async () => {
  const enroll = document.getElementById('enroll');
  if (!enroll) return;
  const session = await fetch('/api/auth/get-session', { credentials: 'same-origin' }).then(r => r.json());
  if (!session?.user) { location.assign('/sign-in?returnTo=%2Fadmin'); return; }
  enroll.hidden = false;
  enroll.addEventListener('submit', async (event) => {
    event.preventDefault();
    event.stopImmediatePropagation();
    const password = document.getElementById('enroll-password').value;
    const response = await fetch('/api/auth/two-factor/enable', { method: 'POST', credentials: 'same-origin', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ password }) });
    const data = await response.json();
    if (!response.ok) throw new Error(data.error || 'MFA setup failed');
    enroll.hidden = true;
    window.__localBackupCodes = data.backupCodes || [];
    const setup = document.getElementById('setup'); setup.hidden = false;
    document.getElementById('setup-key').textContent = data.secret || data.totpURI || 'Use the authenticator QR code';
    if (data.totpURI) {
      const qr = document.getElementById('totp-qr');
      let dataUrl = typeof window.createTotpQrDataUrl === 'function' ? await window.createTotpQrDataUrl(data.totpURI) : null;
      if (!dataUrl) {
        const qrResponse = await fetch(`/api/auth/managed/qr-code?uri=${encodeURIComponent(data.totpURI)}`, { credentials: 'same-origin' });
        const qrData = await qrResponse.json(); dataUrl = qrData.dataUrl;
      }
      if (dataUrl) { qr.src = dataUrl; qr.hidden = false; }
    }
  }, true);
  const confirm = document.getElementById('confirm');
  confirm?.addEventListener('submit', async (event) => {
    event.preventDefault(); event.stopImmediatePropagation();
    const response = await fetch('/api/auth/two-factor/verify-totp', { method: 'POST', credentials: 'same-origin', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code: document.getElementById('setup-code').value }) });
    if (!response.ok) { const message = document.getElementById('message'); message.textContent = 'That code is invalid or expired. Enter the current six-digit code from your authenticator app.'; message.hidden = false; return; }
    document.getElementById('setup').hidden = true; document.getElementById('backup-codes').hidden = false;
    document.getElementById('backup-code-list').replaceChildren(...(window.__localBackupCodes || []).map(code => { const li = document.createElement('li'); li.textContent = code; return li; }));
  }, true);
  const saved = document.getElementById('backup-codes-saved');
  const finish = document.getElementById('finish-enrollment');
  saved?.addEventListener('change', () => { if (finish) finish.disabled = !saved.checked; });
  finish?.addEventListener('click', () => { if (saved.checked) location.assign(new URLSearchParams(location.search).get('returnTo') || '/account'); });
})();
