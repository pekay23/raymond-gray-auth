import { pathToFileURL } from 'node:url';

export async function verifyAuthReleaseHealth({ fetcher = fetch, delay = ms => new Promise(resolve => setTimeout(resolve, ms)), attempts = 6 } = {}) {
  const origin = 'https://auth.raymond-gray.org';
  const checks = [
    ['/api/auth/managed/readiness', async response => (await response.text()) === ''],
    ['/api/auth/get-session', async response => (await response.json()) === null],
    ['/api/auth/.well-known/openid-configuration', async response => {
      const data = await response.json();
      return data.issuer === `${origin  }/api/auth` && typeof data.authorization_endpoint === 'string' && typeof data.token_endpoint === 'string';
    }],
  ];
  let lastFailure = 'unknown';
  for (let attempt = 1; attempt <= attempts; attempt++) {
    let healthy = true;
    for (const [path, validate] of checks) {
      try {
        const response = await fetcher(origin + path, {
          headers: { 'User-Agent': 'RG-Auth-Release-Health/1.0', accept: 'application/json' },
          redirect: 'error', signal: AbortSignal.timeout(20000),
        });
        if (response.status !== 200) {
          lastFailure = `${path  } HTTP ${  response.status  }${response.headers.get('cf-mitigated') === 'challenge' ? ' (edge challenge)' : ''}`;
          healthy = false;
          break;
        }
        if (!await validate(response)) { lastFailure = `${path  } unexpected response`; healthy = false; break; }
      } catch {
        lastFailure = `${path  } request or response validation failed`;
        healthy = false;
        break;
      }
    }
    if (healthy) return;
    if (attempt < attempts) await delay(5000);
  }
  throw new Error(`Production health verification failed: ${  lastFailure}`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    await verifyAuthReleaseHealth();
    console.log('Production schema, anonymous session and OIDC discovery verified.');
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
