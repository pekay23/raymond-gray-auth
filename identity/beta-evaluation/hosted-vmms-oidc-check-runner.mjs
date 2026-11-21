import { readFile } from 'node:fs/promises';
import { spawn } from 'node:child_process';

const envText = await readFile(new URL('./.env.preview.synthetic', import.meta.url), 'utf8');
const values = Object.fromEntries(envText.split(/\r?\n/).filter(line => line && !line.startsWith('#')).map(line => {
  const index = line.indexOf('=');
  return index < 0 ? null : [line.slice(0, index), line.slice(index + 1).replace(/^['"]|['"]$/g, '')];
}).filter(Boolean));
const origin = process.env.AUTH_PREVIEW_ORIGIN || values.AUTH_PREVIEW_ORIGIN;
const shareToken = process.env.AUTH_PREVIEW_SHARE_TOKEN || values.AUTH_PREVIEW_SHARE_TOKEN;
if (!origin || !values.AUTH_PREVIEW_TEST_EMAIL || !values.AUTH_PREVIEW_TEST_PASSWORD) throw new Error('Synthetic OIDC check settings are incomplete.');

if (!shareToken) throw new Error('Protected preview access settings are incomplete.');
const child = spawn('node', ['--import', 'file:///C:/Projects/raymond-gray-vmms/node_modules/tsx/dist/loader.mjs', '../hosted-vmms-oidc-check.mjs'], {
  cwd: new URL('./.preview-upload-account/', import.meta.url),
  env: { ...process.env, AUTH_PREVIEW_ORIGIN: origin, AUTH_PREVIEW_ISSUER: process.env.AUTH_PREVIEW_ISSUER || `${origin}/api/auth`, AUTH_PREVIEW_SHARE_TOKEN: shareToken },
  stdio: ['pipe', 'pipe', 'pipe'],
});
child.stdin.end(JSON.stringify({ email: values.AUTH_PREVIEW_TEST_EMAIL, password: values.AUTH_PREVIEW_TEST_PASSWORD }));
let output = '';
child.stdout.on('data', chunk => { output += chunk.toString(); });
child.stderr.on('data', chunk => { output += chunk.toString(); });
child.on('close', code => {
  if (code === 0 && output.includes('passed')) console.log('Hosted VMMS OIDC check passed.');
  else {
    const safe = output.split(/\r?\n/).filter(line => /Hosted VMMS OIDC preview check did not complete during|Hosted VMMS OIDC failure detail:|OIDC preview:|OIDC diag:|OIDC protected fetch:|Secret values cannot be pulled|^(?:Error|TypeError|ReferenceError|SyntaxError)(?:\s|:)|^Cannot find module|ERR_[A-Z_]+|^\s+code:/.test(line)).join('\n');
    console.error(safe || 'Hosted VMMS OIDC check failed; sensitive command output suppressed.');
    process.exitCode = 1;
  }
});
