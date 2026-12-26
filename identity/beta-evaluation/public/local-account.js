(async () => {
  const account = document.getElementById('account');
  if (!account) return;
  try {
    const response = await fetch('/api/auth/get-session', { credentials: 'same-origin', cache: 'no-store' });
    const data = await response.json();
    if (!data?.user) throw new Error('Your session has expired.');
    document.getElementById('intro').textContent = `Signed in as ${data.user.email}`;
    document.getElementById('heading').textContent = 'Your account';
    document.getElementById('help').hidden = true;
    account.hidden = false;
    document.getElementById('account-status').textContent = 'Your Raymond Gray account is active.';
  } catch (error) { document.getElementById('message').textContent = error.message; document.getElementById('message').hidden = false; }
})();
