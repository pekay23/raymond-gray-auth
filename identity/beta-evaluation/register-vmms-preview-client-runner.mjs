import { readFile, writeFile } from 'node:fs/promises';
import { createProtectedPreviewAuth } from './auth.mjs';

const envText = await readFile(new URL('./.env.preview.synthetic', import.meta.url), 'utf8');
const env = { ...process.env };
for (const line of envText.split(/\r?\n/)) {
  const index = line.indexOf('=');
  if (index < 1 || line.startsWith('#')) continue;
  const key = line.slice(0, index);
  if (/^AUTH_PREVIEW_(SECRET|DIGEST_KEY|DATABASE_URL|PROJECT_ID|DEMO_EMAIL|DEMO_PASSWORD)$/.test(key) || /^AUTH_GOOGLE_CLIENT_(ID|SECRET)$/.test(key)) env[key] = line.slice(index + 1).replace(/^['"]|['"]$/g, '');
}

const vmmsOrigin = 'http://127.0.0.1:4100';
const callback = `${vmmsOrigin}/api/v1/auth/oidc/callback`;
const logoutCallback = `${vmmsOrigin}/api/v1/auth/oidc/logout/callback`;
const target = 'C:/Projects/raymond-gray-vmms/apps/api/.env.shared-auth-preview.local';
const userEmail = env.AUTH_PREVIEW_DEMO_EMAIL;
if (!/^preview-[0-9a-f-]{36}@example\.test$/.test(userEmail || '') || !env.AUTH_PREVIEW_DEMO_PASSWORD) throw new Error('Synthetic preview account is required.');

const service = createProtectedPreviewAuth({
  ...env,
  VERCEL_ENV: 'preview',
  VERCEL_URL: 'raymond-gray-auth-59ovy6n6z-pekay23s-projects.vercel.app',
  VERCEL_PROJECT_ID: 'prj_ZHwGsWF9J4D0xudMJ2V4hEiRxf5M',
}, { clientPrivileges: async ({ action, user }) => action === 'create' && user?.email === userEmail });

let stage = 'preflight';
try {
  const existingFile = await readFile(target, 'utf8').catch(() => '');
  if (existingFile) throw new Error('A local VMMS preview configuration already exists; inspect it before retrying.');
  const context = await service.auth.$context;
  const clients = await context.adapter.findMany({ model: 'oauthClient' });
  if (clients.some(client => client.name === 'Raymond Gray VMMS local preview')) throw new Error('The VMMS preview client already exists; inspect the isolated branch before retrying.');

  const login = await service.auth.handler(new Request(`${service.origin}/api/auth/sign-in/email`, {
    method: 'POST',
    headers: { origin: service.origin, 'content-type': 'application/json' },
    body: JSON.stringify({ email: userEmail, password: env.AUTH_PREVIEW_DEMO_PASSWORD }),
  }));
  const cookies = login.headers.getSetCookie().map(value => value.split(';')[0]).join('; ');
  if (!login.ok || !cookies) throw new Error('The synthetic account could not authenticate for one-time client registration.');

  stage = 'oauth-client-create';
  const client = await service.auth.api.adminCreateOAuthClient({
    headers: new Headers({ cookie: cookies, origin: service.origin }),
    body: {
      client_name: 'Raymond Gray VMMS local preview',
      redirect_uris: [callback],
      post_logout_redirect_uris: [logoutCallback],
      token_endpoint_auth_method: 'client_secret_basic',
      // Better Auth permits loopback HTTP redirects only for the native URI policy.
      // The client remains confidential: its secret stays in the VMMS server config.
      application_type: 'native',
      grant_types: ['authorization_code'],
      response_types: ['code'],
      scope: 'openid profile email',
      skip_consent: false,
      enable_end_session: true,
      require_pkce: true,
    },
  });
  const lines = [
    `OIDC_ISSUER=${JSON.stringify(`${service.origin}/api/auth`)}`,
    `OIDC_CLIENT_ID=${JSON.stringify(client.client_id)}`,
    `OIDC_CLIENT_SECRET=${JSON.stringify(client.client_secret)}`,
    'OIDC_REQUIRE_MFA_ASSURANCE=true',
    `OIDC_CALLBACK_URL=${JSON.stringify(callback)}`,
    `OIDC_LOGOUT_CALLBACK_URL=${JSON.stringify(logoutCallback)}`,
  ];
  stage = 'local-config-write';
  await writeFile(target, `${lines.join('\n')}\n`, { flag: 'wx' });
  console.log('Isolated VMMS preview client registered; credentials saved to the ignored VMMS local config file.');
} catch (error) {
  const expected = error?.message?.startsWith('A local VMMS') || error?.message?.startsWith('The VMMS preview') || error?.message?.startsWith('The synthetic account');
  const code = error?.body?.code || error?.code || error?.statusCode || error?.name || 'unknown';
  const detail = error?.body?.error_description || error?.body?.message;
  console.error(expected ? error.message : `Isolated VMMS preview client setup failed at ${stage} (${code}${detail ? `: ${detail}` : ''}).`);
  process.exitCode = 1;
} finally {
  await service.close();
}
