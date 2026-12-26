const submitLocalLogin = async (event) => {
  event.preventDefault();
  const form = event.currentTarget.matches?.('form') ? event.currentTarget : event.currentTarget.form;
  if (!form || form.dataset.submitting === 'true') return;
  form.dataset.submitting = 'true';
  const button = form.querySelector('button');
  button.disabled = true;
  try {
    const response = await fetch('/api/auth/sign-in/email', { method: 'POST', credentials: 'same-origin', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email: form.email.value, password: form.password.value }) });
    if (!response.ok) throw new Error('Invalid email or password.');
    location.assign('/mfa?returnTo=%2Fadmin');
  } catch (error) { const message = document.getElementById('message'); message.textContent = error.message; message.hidden = false; button.disabled = false; form.dataset.submitting = 'false'; }
};
document.getElementById('login')?.addEventListener('submit', submitLocalLogin, true);
