import { readFile, writeFile } from 'node:fs/promises';
import { spawn } from 'node:child_process';

const envText = await readFile(new URL('./.env.production.local', import.meta.url), 'utf8');
const values = Object.fromEntries(envText.split(/\r?\n/).filter(line => line && !line.startsWith('#')).map(line => {
  const index = line.indexOf('=');
  return index < 0 ? null : [line.slice(0, index), line.slice(index + 1).replace(/^['"]|['"]$/g, '')];
}).filter(Boolean));
const origin = values.AUTH_PRODUCTION_ORIGIN;
const backupCodes = (values.AUTH_OWNER_TEST_BACKUP_CODES || '').split(',').map(code => code.trim()).filter(Boolean);
if (!origin || !values.AUTH_OWNER_TEST_EMAIL || !values.AUTH_OWNER_TEST_PASSWORD || backupCodes.length < 2) {
  throw new Error('Synthetic Production owner-test configuration is incomplete.');
}

const child = spawn('node', ['identity/beta-evaluation/hosted-production-owner-check.mjs'], {
  cwd: 'C:/Projects/raymond-gray-auth',
  env: {
    ...process.env,
    AUTH_PRODUCTION_ORIGIN: origin,
    AUTH_OWNER_TEST_EMAIL: values.AUTH_OWNER_TEST_EMAIL,
    AUTH_OWNER_TEST_PASSWORD: values.AUTH_OWNER_TEST_PASSWORD,
    AUTH_OWNER_TEST_BACKUP_CODE: backupCodes[0],
  },
  stdio: ['ignore', 'pipe', 'pipe'],
});
let output = '';
for (const stream of [child.stdout, child.stderr]) stream.on('data', chunk => { output += chunk.toString(); });
child.on('error', () => { console.error('Production owner-check runner could not start.'); process.exitCode = 1; });
child.on('close', async code => {
  const consumed = output.includes('/api/auth/two-factor/verify-backup-code=200') || output.includes('Production synthetic owner password + recovery-code sign-in');
  if (consumed) {
    try {
      const currentText = await readFile(new URL('./.env.production.local', import.meta.url), 'utf8');
      const lines = currentText.split(/\r?\n/);
      const index = lines.findIndex(line => line.startsWith('AUTH_OWNER_TEST_BACKUP_CODES='));
      if (index < 0) throw new Error('Backup-code setting disappeared.');
      const currentCodes = lines[index].slice(lines[index].indexOf('=') + 1).split(',').map(value => value.trim()).filter(Boolean);
      if (currentCodes[0] !== backupCodes[0]) throw new Error('Backup-code list changed during the check.');
      currentCodes.shift();
      lines[index] = `AUTH_OWNER_TEST_BACKUP_CODES=${currentCodes.join(',')}`;
      await writeFile(new URL('./.env.production.local', import.meta.url), `${lines.filter((line, i) => i < lines.length - 1 || line !== '').join('\n')}\n`);
      console.log('Consumed recovery code removed from the ignored local test file.');
    } catch {
      console.error('A recovery code was accepted, but the ignored local test-file list could not be reconciled.');
      process.exitCode = 1;
    }
  }
  if (code === 0 && output.includes('Production synthetic owner password + recovery-code sign-in')) console.log(output.trim());
  else {
    const safe = output.split(/\r?\n/).filter(line => /^Production synthetic owner check failed at |^Production owner diagnostic:/.test(line));
    if (safe.length) console.error(safe.join('\n'));
    else console.error('Production owner check failed; sensitive command output suppressed.');
    process.exitCode = 1;
  }
});
