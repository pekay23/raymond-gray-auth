import { readFile } from 'node:fs/promises';
import { spawn } from 'node:child_process';

const envText = await readFile(new URL('./.env.preview.synthetic', import.meta.url), 'utf8');
const values = Object.fromEntries(envText.split(/\r?\n/).filter(line => line && !line.startsWith('#')).map(line => {
  const index = line.indexOf('=');
  return index < 0 ? null : [line.slice(0, index), line.slice(index + 1).replace(/^['"]|['"]$/g, '')];
}).filter(Boolean));
const origin = values.AUTH_PREVIEW_ORIGIN;
const shareUrl = values.AUTH_PREVIEW_SHARE_URL;
const email = values.AUTH_PREVIEW_DEMO_EMAIL;
const password = values.AUTH_PREVIEW_DEMO_PASSWORD;
const totpSecret = values.AUTH_PREVIEW_DEMO_TOTP_SECRET;
if (!origin || !shareUrl || !email || !password) throw new Error('Synthetic preview settings are incomplete.');

const child = spawn(process.execPath, ['hosted-browser-check.mjs'], {
  cwd: new URL('.', import.meta.url),
  env: { ...process.env, AUTH_PREVIEW_ORIGIN: origin, AUTH_PREVIEW_SHARE_URL: shareUrl },
  stdio: ['pipe', 'pipe', 'pipe'],
});
child.stdin.end(JSON.stringify({ email, password, totpSecret }));
let output = '';
child.stdout.on('data', chunk => { output += chunk.toString(); });
child.stderr.on('data', chunk => { output += chunk.toString(); });
child.on('close', code => {
  if (code === 0 && output.includes('passed')) console.log('Hosted synthetic MFA, realm administration, OIDC client registration and invitation flow passed.');
  else {
    const diagnostic = output.split(/\r?\n/).map(line => line.replace(/\x1B\[[0-9;]*m/g, '').trim()).find(line => /Synthetic protected-preview browser check failed at|Error:/.test(line));
    console.error(diagnostic ? diagnostic.slice(0, 260) : 'Hosted synthetic browser check failed; no safe diagnostic was emitted.');
    process.exitCode = 1;
  }
});
