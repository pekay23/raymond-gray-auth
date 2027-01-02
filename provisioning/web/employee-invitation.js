const form = document.querySelector('#accept');
const status = document.querySelector('#status');
const start = document.querySelector('#google');
const token = new URLSearchParams(location.hash.slice(1)).get('token');
history.replaceState(null, '', location.pathname);
const validToken = Boolean(token && /^[A-Za-z0-9_-]{43}$/.test(token));
let available = validToken;
if (!available) {
  try {
    const response = await fetch(`${location.pathname  }/proof`);
    available = response.ok && (await response.json()).available;
  } catch { /* Show the unavailable state. */ }
}
if (!available) {
  form.hidden = true;
  start.hidden = true;
  status.textContent = 'This invitation link is unavailable. Ask your administrator for help.';
} else {
  start.addEventListener('click', async () => {
    start.disabled = true;
    try {
      if (validToken) {
        const proof = await fetch(`${location.pathname  }/start`, {
          method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ token }),
        });
        if (!proof.ok) throw Error();
      }
      // Better Auth owns the OAuth state, provider redirect and callback validation.
      const response = await fetch('/api/auth/sign-in/social', {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ provider: 'google', requestSignUp: true, callbackURL: location.pathname }),
      });
      const result = await response.json();
      if (!response.ok || !result.url || new URL(result.url).protocol !== 'https:') throw Error();
      location.assign(result.url);
    } catch {
      status.textContent = 'Unable to start sign-in. Please try again or contact your administrator.';
      start.disabled = false;
    }
  });
  form.addEventListener('submit', async event => {
    event.preventDefault();
    const button = form.querySelector('button');
    button.disabled = true;
    try {
      const response = await fetch(`${location.pathname  }/claim`, {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ ...(validToken ? { token } : {}), consent: true }),
      });
      if (!response.ok) throw Error();
      form.hidden = true;
      start.hidden = true;
      status.textContent = 'Invitation accepted. Return to VMMS to continue.';
    } catch {
      status.textContent = 'Unable to accept the invitation. Check your sign-in and verification, or contact your administrator.';
      button.disabled = false;
    }
  });
}
