import { readFile } from 'node:fs/promises';
import { spawn } from 'node:child_process';

const text = await readFile(new URL('./.env.preview.synthetic', import.meta.url), 'utf8');
const values = Object.fromEntries(text.split(/\r?\n/).filter(line => line && !line.startsWith('#')).map(line => {
  const index = line.indexOf('=');
  return index < 0 ? null : [line.slice(0, index), line.slice(index + 1).replace(/^['"]|['"]$/g, '')];
}).filter(Boolean));
const email = values.AUTH_PREVIEW_TEST_EMAIL;
const password = values.AUTH_PREVIEW_TEST_PASSWORD;
const totpSecret = values.AUTH_PREVIEW_TEST_TOTP_SECRET;
const origin = values.AUTH_PREVIEW_ORIGIN;
const shareUrl = values.AUTH_PREVIEW_SHARE_URL;
if (!origin || !shareUrl || !email || !password) throw new Error('Synthetic browser-check settings are incomplete.');

const child = spawn('node', ['../hosted-link-check.mjs'], {
  cwd: new URL('./.preview-upload-account/', import.meta.url),
  env: { ...process.env, AUTH_PREVIEW_ORIGIN: origin, AUTH_PREVIEW_SHARE_URL: shareUrl, AUTH_PREVIEW_TEST_TOTP_SECRET: totpSecret },
  stdio: ['pipe', 'pipe', 'pipe'],
});
child.stdin.end(JSON.stringify({ email, password }));
let output = '';
child.stdout.on('data', chunk => { output += chunk.toString(); });
child.stderr.on('data', chunk => { output += chunk.toString(); });
child.on('close', code => {
  if (code === 0 && output.includes('passed')) console.log('Hosted MFA and Google-link initiation check passed.');
  else {
    const safe = output.split(/\r?\n/).filter(line => /^Hosted synthetic Google-link check failed at /.test(line)).join('\n');
    console.error(safe || 'Hosted Google-link browser check failed; command output suppressed.');
    process.exitCode = 1;
  }
});
