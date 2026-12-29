// Keep eligibility checks and provider delivery inside the background task.
// Public reset responses must never expose the delivery outcome.
export function createPasswordResetMailer({ pool, apiKey, from, fetcher = fetch, reportFailure = () => console.error('Password reset email delivery failed.') }) {
  if (!apiKey || !from) return undefined;
  return async ({ user, url }) => {
    if (!user?.emailVerified || !user.id || !user.email) return;
    try {
      const credential = await pool.query('select 1 from "account" where "userId"=$1 and "providerId"=$2', [user.id, 'credential']);
      if (!credential.rowCount) return;
      const response = await fetcher('https://api.resend.com/emails', {
        method: 'POST', signal: AbortSignal.timeout(10000),
        headers: { authorization: `Bearer ${apiKey}`, 'content-type': 'application/json' },
        body: JSON.stringify({ from, to: [user.email], subject: 'Reset your Raymond Gray password',
          text: `A password reset was requested for your Raymond Gray account. Open this link within 30 minutes to choose a new password.\n\n${url}\n\nIf you did not request this, ignore this email.` }),
      });
      if (!response.ok) reportFailure();
    } catch { reportFailure(); }
  };
}
