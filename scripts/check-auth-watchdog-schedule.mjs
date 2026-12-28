import { pathToFileURL } from 'node:url';

export async function checkWatchdogSchedule({ accountId, token, fetcher = fetch }) {
  if (!/^[a-f0-9]{32}$/.test(accountId || '') || !token) throw new Error('Cloudflare deployment configuration is missing.');
  const response = await fetcher(`https://api.cloudflare.com/client/v4/accounts/${accountId}/workers/scripts/raymond-gray-auth-watchdog/schedules`, {
    headers: { authorization: `Bearer ${token}` }, redirect: 'error', signal: AbortSignal.timeout(20000),
  });
  if (!response.ok) throw new Error('Cloudflare watchdog schedule readback failed.');
  const data = await response.json();
  if (data.success !== true || !Array.isArray(data.result?.schedules)
    || data.result.schedules.length !== 1 || data.result.schedules[0].cron !== '11 * * * *') {
    throw new Error('Cloudflare watchdog schedule did not match the approved schedule.');
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    await checkWatchdogSchedule({ accountId: process.env.CLOUDFLARE_ACCOUNT_ID, token: process.env.CLOUDFLARE_API_TOKEN });
    console.log('Protected Auth watchdog schedule verified.');
  } catch {
    console.error('Protected Auth watchdog schedule verification failed.');
    process.exitCode = 1;
  }
}
