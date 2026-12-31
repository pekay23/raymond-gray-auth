import { spawn } from 'node:child_process';
import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createServer } from 'node:net';
import assert from 'node:assert/strict';

const dir = await mkdtemp(join(tmpdir(), 'rg-employee-workerd-'));
const listener = createServer();
await new Promise(resolve => listener.listen(0, '127.0.0.1', resolve));
const port = listener.address().port;
await new Promise(resolve => listener.close(resolve));
const main = fileURLToPath(new URL('./employee-fixture.mjs', import.meta.url));
await writeFile(join(dir, 'wrangler.json'), JSON.stringify({ name: 'rg-employee-local-test', main,
  compatibility_date: '2026-12-23', compatibility_flags: ['nodejs_compat'], workers_dev: false }));
const child = spawn('bunx', ['wrangler@4.176.2', 'dev', '--local', '--ip', '127.0.0.1', '--port', String(port), '--config', join(dir, 'wrangler.json')],
  { cwd: dir, detached: true, env: { PATH: process.env.PATH, HOME: process.env.HOME, TMPDIR: process.env.TMPDIR, WRANGLER_SEND_METRICS: 'false', CI: 'true' }, stdio: ['ignore', 'pipe', 'pipe'] });
let logs = '';
child.stdout.on('data', data => { logs += data; });
child.stderr.on('data', data => { logs += data; });
try {
  let ready = false;
  for (let attempt = 0; attempt < 120; attempt++) {
    if (child.exitCode !== null) throw Error('Local Workerd exited before readiness');
    try { ready = (await fetch(`http://127.0.0.1:${port}/health`)).ok; } catch { /* starting */ }
    if (ready) break;
    await new Promise(resolve => setTimeout(resolve, 500));
  }
  if (!ready) throw Error('Local Workerd startup timed out');
  const response = await fetch(`http://127.0.0.1:${port}/run`);
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { create: 202, inbox: 200, encrypted: true, delivered: true, blocked: 404 });
  console.log('Local Workerd synthetic invitation and encrypted inbox passed.');
} catch (error) {
  console.error(error.message, logs.slice(-2500));
  process.exitCode = 1;
} finally {
  try { process.kill(-child.pid, 'SIGTERM'); } catch { /* already stopped */ }
  await new Promise(resolve => child.exitCode !== null ? resolve() : child.once('exit', resolve));
  await rm(dir, { recursive: true, force: true });
}
