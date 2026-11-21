import { spawn } from 'node:child_process';

const input = await new Promise((resolve, reject) => {
  process.stdin.once('data', value => resolve(value.toString().trim()));
  process.stdin.once('error', reject);
});
const { origin, token } = JSON.parse(input);
if (!/^https:\/\/raymond-gray-auth-[a-z0-9-]+\.vercel\.app$/.test(origin || '') || !/^[A-Za-z0-9_-]{32,}$/.test(token || '')) {
  throw new Error('Protected Preview access input is invalid.');
}

const child = spawn('node', ['identity/beta-evaluation/hosted-vmms-oidc-check-runner.mjs'], {
  cwd: 'C:/Projects/raymond-gray-auth',
  env: { ...process.env, AUTH_PREVIEW_ORIGIN: origin, AUTH_PREVIEW_ISSUER: `${origin}/api/auth`, AUTH_PREVIEW_SHARE_TOKEN: token },
  stdio: ['ignore', 'pipe', 'pipe'],
});
for (const stream of [child.stdout, child.stderr]) stream.on('data', chunk => process.stdout.write(chunk));
child.on('error', () => { console.error('Hosted VMMS OIDC check runner could not start.'); process.exitCode = 1; });
child.on('close', code => { process.exitCode = code ?? 1; });
